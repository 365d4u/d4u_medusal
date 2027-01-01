import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import type { StoreCustomProductPricing } from '../../../packages/contracts/src/custom-product-pricing.ts'
import * as customProductPricing from '../src/lib/custom-product-pricing.ts'
import * as contactUrlTrigger from '../src/lib/contact-url-trigger.ts'
import * as floatingContactBus from '../src/lib/floating-contact-bus.ts'
import * as formatLib from '../src/lib/format.ts'
import * as mediaUrlLib from '../src/lib/media-url.ts'
import * as responsiveImagesLib from '../src/lib/responsive-images.ts'
import * as siteAssetsLib from '../src/lib/site-assets.ts'
import type { CatalogProductCard } from '../src/lib/storefront-api.ts'
import * as waterfallLayoutLib from '../src/lib/waterfall-layout.ts'
import * as whatsHotLib from '../src/lib/whats-hot.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

const PRICING_QUOTE_ONLY: StoreCustomProductPricing = {
  pricing_mode: 'custom_quote',
  currency_code: 'usd',
  deposit_cents: null,
  estimated_total_min_cents: null,
  estimated_total_max_cents: null,
  estimated_price_note: null,
  self_serve_deposit_enabled: false,
}

const PRICING_DEPOSIT_ONLY: StoreCustomProductPricing = {
  pricing_mode: 'custom_quote',
  currency_code: 'usd',
  deposit_cents: 10000,
  estimated_total_min_cents: null,
  estimated_total_max_cents: null,
  estimated_price_note: null,
  self_serve_deposit_enabled: false,
}

const PRICING_RANGE_DEPOSIT: StoreCustomProductPricing = {
  pricing_mode: 'custom_quote',
  currency_code: 'usd',
  deposit_cents: 10000,
  estimated_total_min_cents: 95000,
  estimated_total_max_cents: 150000,
  estimated_price_note: null,
  self_serve_deposit_enabled: true,
}

function loadTsxModule<T extends Record<string, unknown>>(
  relPath: string,
  mocks: Record<string, unknown>
): T {
  const source = readFileSync(path.join(SRC_ROOT, relPath), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  })
  const mod = { exports: {} as T }
  new Function('require', 'module', 'exports', 'React', outputText)(
    (spec: string) => {
      if (spec in mocks) return mocks[spec]
      throw new Error(`Unexpected import ${spec} in ${relPath}`)
    },
    mod,
    mod.exports,
    mocks.react ?? React
  )
  return mod.exports
}

function loadCards() {
  const ObsidianPlaceholderMod = loadTsxModule<{
    ObsidianPlaceholder: React.ComponentType<Record<string, unknown>>
  }>('components/storefront/ObsidianPlaceholder.tsx', {
    react: React,
    '@/lib/site-assets': siteAssetsLib,
  })

  const SafeMediaImageMod = loadTsxModule<{
    SafeMediaImage: React.ComponentType<Record<string, unknown>>
  }>('components/storefront/SafeMediaImage.tsx', {
    react: React,
    '@/lib/media-url': mediaUrlLib,
    '@/lib/responsive-images': responsiveImagesLib,
    './ObsidianPlaceholder': ObsidianPlaceholderMod,
  })

  const CardCoverVideoMod = loadTsxModule<{
    CardCoverVideo: React.ComponentType<Record<string, unknown>>
  }>('components/storefront/CardCoverVideo.tsx', {
    react: React,
    '@/lib/media-url': mediaUrlLib,
    '@/lib/responsive-images': responsiveImagesLib,
    '@/components/catalog/WaterfallVideoContext': {
      useWaterfallVideoCoordinator: () => null,
    },
    './SafeMediaImage': SafeMediaImageMod,
  })

  const capturedQuoteTriggers: Array<{
    href: string
    props: Record<string, unknown>
  }> = []

  const ReactProxy = new Proxy(React, {
    get(target, prop, receiver) {
      if (prop === 'createElement') {
        return function wrappedCreateElement(
          type: unknown,
          props: Record<string, unknown> | null,
          ...children: unknown[]
        ) {
          if (
            type === 'a' &&
            props &&
            props['data-card-custom-quote-trigger'] === 'true'
          ) {
            capturedQuoteTriggers.push({
              href: String(props.href ?? ''),
              props,
            })
          }
          return target.createElement(
            type as React.ElementType,
            props,
            ...(children as React.ReactNode[])
          )
        }
      }
      return Reflect.get(target, prop, receiver)
    },
  })

  const commonMocks: Record<string, unknown> = {
    react: ReactProxy,
    'next/link': {
      __esModule: true,
      default: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown>) =>
        React.createElement('a', { href: String(href), ...rest }, children as React.ReactNode),
    },
    'lucide-react': {
      Heart: (props: Record<string, unknown>) => React.createElement('svg', props),
    },
    '@/lib/format': formatLib,
    '@/lib/media-url': mediaUrlLib,
    '@/lib/responsive-images': responsiveImagesLib,
    '@/lib/whats-hot': whatsHotLib,
    '@/lib/custom-product-pricing': customProductPricing,
    '@/lib/floating-contact-bus': floatingContactBus,
    '@/lib/waterfall-layout': waterfallLayoutLib,
    './CardCoverVideo': CardCoverVideoMod,
    './SafeMediaImage': SafeMediaImageMod,
    './CardNavigationFeedback': { CardNavigationFeedback: () => null },
    './useIntentPrefetch': {
      useIntentPrefetch: () => ({
        onHoverStart: () => {},
        onHoverEnd: () => {},
        onFocusPrefetch: () => {},
      }),
    },
  }

  const EditorialShowcaseCardMod = loadTsxModule<{
    EditorialShowcaseCard: React.ComponentType<Record<string, unknown>>
  }>('components/storefront/EditorialShowcaseCard.tsx', commonMocks)

  const ProductCardMod = loadTsxModule<{
    ProductCard: React.ComponentType<Record<string, unknown>>
  }>('components/storefront/ProductCard.tsx', commonMocks)

  return {
    EditorialShowcaseCard: EditorialShowcaseCardMod.EditorialShowcaseCard,
    ProductCard: ProductCardMod.ProductCard,
    capturedQuoteTriggers,
  }
}

function makeProduct(overrides: Partial<CatalogProductCard> = {}): CatalogProductCard {
  return {
    id: 'prod_item717_1',
    handle: 'custom-diamond-pendant',
    title: 'Custom Diamond Pendant',
    subtitle: null,
    href: '/product/custom-diamond-pendant',
    image: 'https://img.365d4u.com/c365/item717/pendant.jpg',
    image_width: 1080,
    image_height: 1080,
    hoverImage: null,
    cover_video_url: null,
    cover_video_width: null,
    cover_video_height: null,
    video: null,
    video_url: null,
    video_width: null,
    video_height: null,
    price: null,
    compareAtPrice: null,
    currencyCode: 'USD',
    hasFromPrefix: false,
    requiresQuote: true,
    customPricing: PRICING_QUOTE_ONLY,
    isReadyToShip: false,
    inStock: false,
    discountPercent: null,
    badge: null,
    primaryTag: null,
    sale: null,
    ratingAvg: 4.9,
    reviewCount: 12,
    favoritesCount: 88,
    isFlashSale: false,
    flashEndTs: null,
    flashRemaining: null,
    flashSold: null,
    isSemiCustom: false,
    ...overrides,
  }
}

/**
 * Verifies HTML markup never nests interactive <a> or <button> elements inside <a>.
 */
function assertNoNestedInteractiveAnchors(html: string, label: string): void {
  const tagRe = /<\/?(a|button)\b[^>]*>/gi
  let anchorDepth = 0
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(html)) !== null) {
    const raw = match[0]
    const tag = match[1].toLowerCase()
    const isClose = raw.startsWith('</')
    if (tag === 'a') {
      if (isClose) {
        anchorDepth -= 1
        assert.ok(anchorDepth >= 0, `${label}: unmatched closing </a>`)
      } else {
        assert.equal(anchorDepth, 0, `${label}: nested <a> found inside <a>`)
        anchorDepth += 1
      }
    } else if (tag === 'button' && !isClose) {
      assert.equal(anchorDepth, 0, `${label}: nested <button> found inside <a>`)
    }
  }
  assert.equal(anchorDepth, 0, `${label}: unclosed <a> tag`)
}

function withMockWindowDispatch(
  claimEvent: boolean,
  fn: (
    dispatched: Array<{
      type: string
      cancelable: boolean
      detail: floatingContactBus.FloatingContactOpenDetail | undefined
    }>
  ) => void
): void {
  const dispatched: Array<{
    type: string
    cancelable: boolean
    detail: floatingContactBus.FloatingContactOpenDetail | undefined
  }> = []
  const prevWindow = (globalThis as { window?: unknown }).window
  try {
    ;(globalThis as { window?: unknown }).window = {
      dispatchEvent(evt: CustomEvent<floatingContactBus.FloatingContactOpenDetail>) {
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
    fn(dispatched)
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window
    } else {
      ;(globalThis as { window?: unknown }).window = prevWindow
    }
  }
}

describe('Item 717: Homepage & storefront Custom Quote card trigger opens Contact Us without nested interactive elements', () => {
  const { EditorialShowcaseCard, ProductCard, capturedQuoteTriggers } = loadCards()

  it('EditorialShowcaseCard renders non-nested DOM with product link on media/title and Contact Us trigger on Custom Quote area across all 3 homepage shelves', () => {
    const customCases: Array<{
      label: string
      sectionKey: 'fresh-drops' | 'whats-hot' | 'collections'
      product: CatalogProductCard
      expectedPrimary: string
      expectedSecondary: string | null
    }> = [
      {
        label: 'fresh-drops quote_only (Custom Quote Made to order)',
        sectionKey: 'fresh-drops',
        product: makeProduct({
          id: 'prod_quote_only',
          handle: 'bespoke-pendant',
          href: '/product/bespoke-pendant',
          title: 'Bespoke Diamond Pendant',
          customPricing: PRICING_QUOTE_ONLY,
        }),
        expectedPrimary: 'Custom Quote',
        expectedSecondary: 'Made to order',
      },
      {
        label: 'whats-hot deposit_only (Custom Quote Start with $100 deposit)',
        sectionKey: 'whats-hot',
        product: makeProduct({
          id: 'prod_deposit_only',
          handle: 'iced-medallion',
          href: '/product/iced-medallion',
          title: 'Iced Lion Medallion',
          customPricing: PRICING_DEPOSIT_ONLY,
        }),
        expectedPrimary: 'Custom Quote',
        expectedSecondary: 'Start with $100 deposit',
      },
      {
        label: 'collections deposit_only (Custom Quote Start with $100 deposit)',
        sectionKey: 'collections',
        product: makeProduct({
          id: 'prod_collections_deposit',
          handle: 'custom-script-chain',
          href: '/product/custom-script-chain',
          title: 'Custom Script Chain',
          customPricing: PRICING_DEPOSIT_ONLY,
        }),
        expectedPrimary: 'Custom Quote',
        expectedSecondary: 'Start with $100 deposit',
      },
      {
        label: 'collections range estimate + deposit',
        sectionKey: 'collections',
        product: makeProduct({
          id: 'prod_range',
          handle: 'diamond-cuban',
          href: '/product/diamond-cuban',
          title: 'Diamond Cuban Custom',
          customPricing: PRICING_RANGE_DEPOSIT,
        }),
        expectedPrimary: 'Est. $950 – $1,500',
        expectedSecondary: '$100 deposit to start',
      },
      {
        label: 'legacy requiresQuote without customPricing',
        sectionKey: 'fresh-drops',
        product: makeProduct({
          id: 'prod_legacy_quote',
          handle: 'legacy-bespoke',
          href: '/product/legacy-bespoke',
          title: 'Legacy Bespoke Piece',
          requiresQuote: true,
          customPricing: null,
        }),
        expectedPrimary: 'Custom Quote',
        expectedSecondary: null,
      },
    ]

    for (const c of customCases) {
      capturedQuoteTriggers.length = 0
      const html = renderToStaticMarkup(
        React.createElement(EditorialShowcaseCard, {
          product: c.product,
          sectionKey: c.sectionKey,
          order: 0,
        })
      )

      // Outer container is a <div>, never nested <a>/<button>
      assert.match(html, /^<div\b[^>]*data-editorial-card=/)
      assertNoNestedInteractiveAnchors(html, c.label)

      // Image and title live inside the product detail link
      const productLinkMatch = html.match(
        new RegExp(`<a\\b[^>]*href="${c.product.href}"[^>]*>([\\s\\S]*?)<\\/a>`)
      )
      assert.ok(productLinkMatch, `${c.label}: expected product detail <a>`)
      assert.ok(
        productLinkMatch[1].includes('<img'),
        `${c.label}: product link must wrap media image`
      )
      assert.ok(
        productLinkMatch[1].includes(c.product.title),
        `${c.label}: product link must wrap title`
      )
      assert.equal(
        productLinkMatch[1].includes('data-card-custom-quote-trigger'),
        false,
        `${c.label}: product link must not contain custom quote trigger`
      )

      // Independent Contact Us trigger wraps the full Custom Quote pricing block
      const quoteLinkMatch = html.match(
        /<a\b[^>]*data-card-custom-quote-trigger="true"[^>]*>([\s\S]*?)<\/a>/
      )
      assert.ok(quoteLinkMatch, `${c.label}: expected custom quote trigger <a>`)
      assert.ok(quoteLinkMatch[0].includes('href="/contact"'))
      assert.ok(quoteLinkMatch[0].includes('data-floating-contact-external-trigger="true"'))
      assert.ok(quoteLinkMatch[0].includes('aria-haspopup="dialog"'))
      assert.ok(quoteLinkMatch[1].includes(c.expectedPrimary))
      if (c.expectedSecondary) {
        assert.ok(quoteLinkMatch[1].includes(c.expectedSecondary))
      }

      // Clicking the trigger dispatches 365d4u:floating-contact:open with source: 'catalog_quote'
      assert.equal(capturedQuoteTriggers.length, 1)
      const onClick = capturedQuoteTriggers[0].props.onClick as (
        evt: Record<string, unknown>
      ) => void
      assert.equal(typeof onClick, 'function')

      const fakeAnchorEl = { tagName: 'A' } as unknown as HTMLElement
      withMockWindowDispatch(true, (dispatched) => {
        let prevented = false
        onClick({
          button: 0,
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          detail: 1,
          clientX: 320,
          clientY: 640,
          currentTarget: fakeAnchorEl,
          preventDefault: () => {
            prevented = true
          },
        })
        assert.equal(prevented, true, `${c.label}: must preventDefault when widget claims open`)
        assert.equal(dispatched.length, 1)
        assert.equal(dispatched[0].type, floatingContactBus.FLOATING_CONTACT_OPEN_EVENT)
        assert.equal(dispatched[0].cancelable, true)
        assert.deepEqual(dispatched[0].detail, {
          source: 'catalog_quote',
          returnFocusEl: fakeAnchorEl,
          clientX: 320,
          clientY: 640,
        })
      })

      // Unhandled event (widget unavailable / silent route) gracefully falls back to /contact
      withMockWindowDispatch(false, (dispatched) => {
        let prevented = false
        onClick({
          button: 0,
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          detail: 1,
          clientX: 120,
          clientY: 440,
          currentTarget: fakeAnchorEl,
          preventDefault: () => {
            prevented = true
          },
        })
        assert.equal(dispatched.length, 1)
        assert.equal(prevented, false, `${c.label}: must fall back to /contact when unclaimed`)
      })

      // Keyboard activation omits clientX/clientY so double-tap guard never suppresses Enter
      withMockWindowDispatch(true, (dispatched) => {
        let prevented = false
        onClick({
          button: 0,
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          detail: 0,
          clientX: 0,
          clientY: 0,
          currentTarget: fakeAnchorEl,
          preventDefault: () => {
            prevented = true
          },
        })
        assert.equal(prevented, true)
        assert.deepEqual(dispatched[0].detail, {
          source: 'catalog_quote',
          returnFocusEl: fakeAnchorEl,
        })
      })

      // Modifier keys and middle click keep native /contact link navigation
      for (const mod of [
        { button: 1 },
        { metaKey: true },
        { ctrlKey: true },
        { shiftKey: true },
        { altKey: true },
      ]) {
        withMockWindowDispatch(true, (dispatched) => {
          let prevented = false
          onClick({
            button: 0,
            metaKey: false,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            detail: 1,
            clientX: 100,
            clientY: 200,
            currentTarget: fakeAnchorEl,
            preventDefault: () => {
              prevented = true
            },
            ...mod,
          })
          assert.equal(dispatched.length, 0)
          assert.equal(prevented, false)
        })
      }
    }
  })

  it('EditorialShowcaseCard keeps standard priced and unavailable cards as direct product links with no contact trigger', () => {
    for (const product of [
      makeProduct({
        id: 'prod_std',
        handle: 'cuban-chain-12mm',
        href: '/product/cuban-chain-12mm',
        title: '12mm Cuban Chain',
        requiresQuote: false,
        customPricing: null,
        price: '290.00',
        compareAtPrice: '590.00',
        inStock: true,
      }),
      makeProduct({
        id: 'prod_unavail',
        handle: 'archived-ring',
        href: '/product/archived-ring',
        title: 'Archived Ring',
        requiresQuote: false,
        customPricing: null,
        price: null,
        inStock: false,
      }),
    ]) {
      capturedQuoteTriggers.length = 0
      const html = renderToStaticMarkup(
        React.createElement(EditorialShowcaseCard, {
          product,
          sectionKey: 'fresh-drops',
          order: 0,
        })
      )
      assert.match(html, /^<a\b[^>]*data-editorial-card="fresh-drops"/)
      assert.ok(html.includes(`href="${product.href}"`))
      assert.equal(html.includes('href="/contact"'), false)
      assert.equal(html.includes('data-card-custom-quote-trigger'), false)
      assert.equal(capturedQuoteTriggers.length, 0)
      assertNoNestedInteractiveAnchors(html, product.id)
    }
  })

  it('ProductCard renders non-nested Custom Quote Contact Us trigger in both carousel & grid layouts while keeping standard cards untouched', () => {
    for (const layout of ['carousel', 'grid'] as const) {
      for (const product of [
        makeProduct({
          id: `pc_quote_${layout}`,
          handle: 'pc-quote-pendant',
          href: '/product/pc-quote-pendant',
          title: 'PC Custom Quote Pendant',
          customPricing: PRICING_QUOTE_ONLY,
        }),
        makeProduct({
          id: `pc_deposit_${layout}`,
          handle: 'pc-deposit-chain',
          href: '/product/pc-deposit-chain',
          title: 'PC Deposit Chain',
          customPricing: PRICING_DEPOSIT_ONLY,
        }),
        makeProduct({
          id: `pc_legacy_${layout}`,
          handle: 'pc-legacy-ring',
          href: '/product/pc-legacy-ring',
          title: 'PC Legacy Ring',
          requiresQuote: true,
          customPricing: null,
        }),
      ]) {
        capturedQuoteTriggers.length = 0
        const html = renderToStaticMarkup(
          React.createElement(ProductCard, { product, layout, order: 0 })
        )
        assert.match(html, /^<div\b[^>]*data-product-card=/)
        assertNoNestedInteractiveAnchors(html, product.id)
        assert.ok(html.includes(`href="${product.href}"`))
        assert.ok(html.includes('href="/contact"'))
        assert.ok(html.includes('data-floating-contact-external-trigger="true"'))
        assert.ok(html.includes('data-card-custom-quote-trigger="true"'))

        // Clicking quote trigger dispatches 365d4u:floating-contact:open
        assert.equal(capturedQuoteTriggers.length, 1)
        const onClick = capturedQuoteTriggers[0].props.onClick as (
          evt: Record<string, unknown>
        ) => void
        const fakeAnchorEl = { tagName: 'A' } as unknown as HTMLElement
        withMockWindowDispatch(true, (dispatched) => {
          let prevented = false
          onClick({
            button: 0,
            metaKey: false,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            detail: 1,
            clientX: 250,
            clientY: 500,
            currentTarget: fakeAnchorEl,
            preventDefault: () => {
              prevented = true
            },
          })
          assert.equal(prevented, true)
          assert.equal(dispatched.length, 1)
          assert.equal(dispatched[0].type, floatingContactBus.FLOATING_CONTACT_OPEN_EVENT)
          assert.deepEqual(dispatched[0].detail, {
            source: 'catalog_quote',
            returnFocusEl: fakeAnchorEl,
            clientX: 250,
            clientY: 500,
          })
        })
      }

      // Standard ProductCard remains a single <a href={product.href}> with no Contact Us trigger
      capturedQuoteTriggers.length = 0
      const stdProduct = makeProduct({
        id: `pc_std_${layout}`,
        handle: 'pc-standard-bracelet',
        href: '/product/pc-standard-bracelet',
        title: 'PC Standard Bracelet',
        requiresQuote: false,
        customPricing: null,
        price: '320.00',
        inStock: true,
      })
      const stdHtml = renderToStaticMarkup(
        React.createElement(ProductCard, { product: stdProduct, layout, order: 0 })
      )
      assert.match(stdHtml, /^<a\b[^>]*data-product-card=/)
      assert.ok(stdHtml.includes(`href="${stdProduct.href}"`))
      assert.equal(stdHtml.includes('href="/contact"'), false)
      assert.equal(stdHtml.includes('data-card-custom-quote-trigger'), false)
      assert.equal(capturedQuoteTriggers.length, 0)
      assertNoNestedInteractiveAnchors(stdHtml, stdProduct.id)
    }
  })

  it('audits all homepage horizontal product rails and enforces zero backdrop-blur & shared bus wiring', () => {
    const homeSrc = readFileSync(path.join(SRC_ROOT, 'app/page.tsx'), 'utf8')
    const shelfSrc = readFileSync(
      path.join(SRC_ROOT, 'components/storefront/ProductShelfCarousel.tsx'),
      'utf8'
    )
    const whatsHotSrc = readFileSync(
      path.join(SRC_ROOT, 'components/storefront/WhatsHotShowcase.tsx'),
      'utf8'
    )
    const editorialSrc = readFileSync(
      path.join(SRC_ROOT, 'components/storefront/EditorialShowcaseCard.tsx'),
      'utf8'
    )
    const productCardSrc = readFileSync(
      path.join(SRC_ROOT, 'components/storefront/ProductCard.tsx'),
      'utf8'
    )

    // Homepage custom-quote shelves delegate to EditorialShowcaseCard (Fresh Drops replaced by Hot Stories in Item 1026)
    assert.equal(homeSrc.includes('sectionKey="fresh-drops"'), false)
    assert.ok(homeSrc.includes('<HomepageStoriesSection'))
    assert.ok(homeSrc.includes('<WhatsHotShowcase'))
    assert.ok(homeSrc.includes('sectionKey="collections"'))
    assert.ok(shelfSrc.includes('<EditorialShowcaseCard'))
    assert.ok(whatsHotSrc.includes('<EditorialShowcaseCard'))

    for (const [name, src] of [
      ['EditorialShowcaseCard.tsx', editorialSrc],
      ['ProductCard.tsx', productCardSrc],
    ] as const) {
      const clean = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '')
      assert.ok(
        clean.includes("import { openFloatingContactWidget } from '@/lib/floating-contact-bus'"),
        `${name} must import openFloatingContactWidget from @/lib/floating-contact-bus`
      )
      assert.ok(
        clean.includes("source: 'catalog_quote'"),
        `${name} must pass source: 'catalog_quote'`
      )
      assert.ok(
        clean.includes('data-floating-contact-external-trigger="true"'),
        `${name} must tag external trigger attribute`
      )
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(clean),
        false,
        `${name} must never introduce backdrop-blur`
      )
    }
  })

  it('routes catalog_quote triggers exclusively to MobileBottomTabBar on <768px TabBar routes, falls back to FloatingContactWidget on /track/* & desktop, and tracks open once', () => {
    // Semantic alias preserved alongside openFloatingContactWidget
    assert.equal(
      floatingContactBus.openContactMenu,
      floatingContactBus.openFloatingContactWidget
    )

    // 375/393px with MobileBottomTabBar visible: TabBar claims catalog_quote, desktop widget yields
    assert.equal(
      contactUrlTrigger.shouldMobileTabBarClaimContactOpen({
        visible: true,
        source: 'catalog_quote',
      }),
      true
    )
    assert.equal(
      contactUrlTrigger.shouldFloatingContactYieldToMobileTabBar({
        defaultPrevented: false,
        source: 'catalog_quote',
        isMobileViewport: true,
        hideTriggerForMobileTabBar: true,
        mobileTabBarMounted: true,
      }),
      true
    )
    assert.equal(
      contactUrlTrigger.shouldTrackFloatingContactOpen('catalog_quote'),
      true
    )

    // Mobile route without TabBar (e.g. /track/*): TabBar hidden, FloatingContactWidget claims
    assert.equal(
      contactUrlTrigger.shouldMobileTabBarClaimContactOpen({
        visible: false,
        source: 'catalog_quote',
      }),
      false
    )
    assert.equal(
      contactUrlTrigger.shouldFloatingContactYieldToMobileTabBar({
        defaultPrevented: false,
        source: 'catalog_quote',
        isMobileViewport: true,
        hideTriggerForMobileTabBar: false,
        mobileTabBarMounted: false,
      }),
      false
    )

    // Desktop (>= 768px): TabBar hidden, FloatingContactWidget claims
    assert.equal(
      contactUrlTrigger.shouldFloatingContactYieldToMobileTabBar({
        defaultPrevented: false,
        source: 'catalog_quote',
        isMobileViewport: false,
        hideTriggerForMobileTabBar: true,
        mobileTabBarMounted: false,
      }),
      false
    )

    // CategoryHeroBanner passes clientX/clientY alongside HeroBanner for consistent pointer guard
    const categoryHeroSrc = readFileSync(
      path.join(SRC_ROOT, 'components/catalog/CategoryHeroBanner.tsx'),
      'utf8'
    )
    assert.match(categoryHeroSrc, /clientX:\s*e\.clientX/)
    assert.match(categoryHeroSrc, /clientY:\s*e\.clientY/)
  })
})
