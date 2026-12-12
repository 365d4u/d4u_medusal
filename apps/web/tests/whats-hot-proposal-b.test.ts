import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  deriveWhatsHotMicroTag,
  formatWhatsHotTabLabel,
  resolveWhatsHotPriceDisplay,
  resolveWhatsHotViewAllHref,
} from '../src/lib/whats-hot.ts'

describe('Item 157: Homepage What\'s Hot Proposal B helpers & invariants', () => {
  it('cleans hot-tag display labels cleanly while preserving Medusa tag slugs', () => {
    assert.equal(formatWhatsHotTabLabel('New Arrival 2026!!'), 'New Arrival 2026')
    assert.equal(formatWhatsHotTabLabel('For HER'), 'For HER')
    assert.equal(formatWhatsHotTabLabel('under $500'), 'Under $500')
    assert.equal(formatWhatsHotTabLabel('  Flash Drop!!! '), 'Flash Drop')
    assert.equal(formatWhatsHotTabLabel('   '), '')
  })

  it('derives truthful micro-tags from real product state and active tab fallback', () => {
    // Flash sale with real discount % -> rose-red FLASH -51%
    const flashCard = deriveWhatsHotMicroTag(
      {
        isFlashSale: true,
        sale: { active: true, label: null, endsAt: null, remaining: 10, isLive: false },
        discountPercent: 51,
        requiresQuote: false,
        isReadyToShip: false,
        badge: 'Flash -51%',
        primaryTag: null,
      },
      { key: 'under-500', label: 'under $500' }
    )
    assert.deepEqual(flashCard, { label: 'FLASH -51%', tone: 'flash' })

    // Active sale with custom label & no discount %
    const liveOfferCard = deriveWhatsHotMicroTag(
      {
        isFlashSale: false,
        sale: { active: true, label: 'Holiday Drop', endsAt: null, remaining: 5, isLive: false },
        discountPercent: null,
        requiresQuote: false,
        isReadyToShip: false,
        badge: null,
        primaryTag: null,
      },
      { key: 'new-arrival-2026', label: 'New Arrival 2026!!' }
    )
    assert.deepEqual(liveOfferCard, { label: 'HOLIDAY DROP', tone: 'flash' })

    // Bespoke / requiresQuote -> muted BESPOKE
    const bespokeCard = deriveWhatsHotMicroTag(
      {
        isFlashSale: false,
        sale: null,
        discountPercent: null,
        requiresQuote: true,
        isReadyToShip: false,
        badge: null,
        primaryTag: null,
      },
      { key: 'new-arrival-2026', label: 'New Arrival 2026!!' }
    )
    assert.deepEqual(bespokeCard, { label: 'BESPOKE', tone: 'muted' })

    // Active tab fallbacks for standard priced items
    const baseStandard = {
      isFlashSale: false,
      sale: null,
      discountPercent: null,
      requiresQuote: false,
      isReadyToShip: false,
      badge: null,
      primaryTag: null,
    }
    assert.deepEqual(
      deriveWhatsHotMicroTag(baseStandard, {
        key: 'new-arrival-2026',
        label: 'New Arrival 2026!!',
      }),
      { label: 'NEW ARRIVAL', tone: 'muted' }
    )
    assert.deepEqual(
      deriveWhatsHotMicroTag(baseStandard, { key: 'lady', label: 'For HER' }),
      { label: 'FOR HER', tone: 'muted' }
    )
    assert.deepEqual(
      deriveWhatsHotMicroTag(baseStandard, { key: 'under-500', label: 'under $500' }),
      { label: 'UNDER $500', tone: 'muted' }
    )

    // Unknown tab falls back cleanly to cleaned tab label (never hardcoded fake badge)
    assert.deepEqual(
      deriveWhatsHotMicroTag(baseStandard, { key: 'custom-tag', label: 'Atelier Picks!' }),
      { label: 'ATELIER PICKS', tone: 'muted' }
    )
  })

  it('enforces strict pricing invariants: Custom Quote, Unavailable, $0.00, and sale strikethrough', () => {
    // 1. requires_quote: true -> Custom Quote (even if stray price present)
    const quote = resolveWhatsHotPriceDisplay({
      requiresQuote: true,
      price: '100.00',
      compareAtPrice: null,
      currencyCode: 'USD',
      hasFromPrefix: true,
      isFlashSale: false,
      sale: null,
    })
    assert.deepEqual(quote, {
      kind: 'custom_quote',
      primaryText: 'Custom Quote',
      compareAtText: null,
      isSale: false,
    })

    // 2. requires_quote: false && from_price === null -> Unavailable (NEVER Custom Quote)
    const unavailable = resolveWhatsHotPriceDisplay({
      requiresQuote: false,
      price: null,
      compareAtPrice: null,
      currencyCode: 'USD',
      hasFromPrefix: false,
      isFlashSale: false,
      sale: null,
    })
    assert.deepEqual(unavailable, {
      kind: 'unavailable',
      primaryText: 'Unavailable',
      compareAtText: null,
      isSale: false,
    })
    assert.notEqual(unavailable.primaryText, 'Custom Quote')

    // 3. from_price === 0 -> "$0.00" (valid non-null zero price)
    const zeroPrice = resolveWhatsHotPriceDisplay({
      requiresQuote: false,
      price: '0',
      compareAtPrice: null,
      currencyCode: 'USD',
      hasFromPrefix: false,
      isFlashSale: false,
      sale: null,
    })
    assert.deepEqual(zeroPrice, {
      kind: 'priced',
      primaryText: '$0.00',
      compareAtText: null,
      isSale: false,
    })

    // 4. Sale price + compare-at strikethrough
    const salePrice = resolveWhatsHotPriceDisplay({
      requiresQuote: false,
      price: '290.00',
      compareAtPrice: '590.00',
      currencyCode: 'USD',
      hasFromPrefix: true,
      isFlashSale: true,
      sale: { active: true, label: null, endsAt: null, remaining: 10, isLive: false },
    })
    assert.deepEqual(salePrice, {
      kind: 'priced',
      primaryText: 'From $290.00',
      compareAtText: '$590.00',
      isSale: true,
    })

    // 5. Equal compare-at price must NOT show strikethrough
    const noDiscount = resolveWhatsHotPriceDisplay({
      requiresQuote: false,
      price: '390.00',
      compareAtPrice: '390.00',
      currencyCode: 'USD',
      hasFromPrefix: true,
      isFlashSale: false,
      sale: null,
    })
    assert.deepEqual(noDiscount, {
      kind: 'priced',
      primaryText: 'From $390.00',
      compareAtText: null,
      isSale: false,
    })
  })

  it('resolves View All href cleanly to active tag slug query', () => {
    assert.equal(
      resolveWhatsHotViewAllHref(
        { key: 'new-arrival-2026', moreHref: '/shop?tag=new-arrival-2026' },
        '/shop'
      ),
      '/shop?tag=new-arrival-2026'
    )
    assert.equal(
      resolveWhatsHotViewAllHref({ key: 'lady', moreHref: '' }, '/shop'),
      '/shop?tag=lady'
    )
    assert.equal(resolveWhatsHotViewAllHref(null, '/shop'), '/shop')
  })

  it('enforces Proposal B structural guarantees, solid surfaces (zero backdrop-blur), and Item 156 zero-white-flash hover redline', () => {
    const webRoot = path.resolve(import.meta.dirname, '..')
    const showcaseSrc = readFileSync(
      path.join(webRoot, 'src/components/storefront/WhatsHotShowcase.tsx'),
      'utf8'
    )
    const helperSrc = readFileSync(
      path.join(webRoot, 'src/lib/whats-hot.ts'),
      'utf8'
    )
    const homePageSrc = readFileSync(
      path.join(webRoot, 'src/app/page.tsx'),
      'utf8'
    )

    const stripComments = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    const cleanShowcase = stripComments(showcaseSrc)

    // Proposal B markers & warm-stone band tokens
    assert.ok(cleanShowcase.includes('data-home-whats-hot="proposal-b"'))
    assert.ok(cleanShowcase.includes('bg-[#F7F6F3]'))
    assert.ok(cleanShowcase.includes('border-y border-[#ECE9E2]'))
    assert.ok(cleanShowcase.includes('FEATURED SELECTION'))
    assert.ok(cleanShowcase.includes('aspect-[4/5]'))
    assert.ok(cleanShowcase.includes('View All'))
    assert.ok(cleanShowcase.includes('/shop/api/catalog-shelf?kind=tag&key='))

    // Solid surfaces redline: ZERO backdrop-blur / glassmorphism
    assert.doesNotMatch(
      cleanShowcase,
      /backdrop-blur|backdrop-filter/i,
      'WhatsHotShowcase must use solid surfaces only — zero backdrop-blur'
    )

    // Item 156 hover redline: base image permanently opacity-100, readiness-gated hover image
    assert.doesNotMatch(
      cleanShowcase,
      /group-hover:opacity-0/,
      'WhatsHotShowcase must never fade out base image with group-hover:opacity-0'
    )
    assert.doesNotMatch(
      cleanShowcase,
      /md:opacity-0/,
      'WhatsHotShowcase must never fade out base image with md:opacity-0'
    )
    assert.ok(cleanShowcase.includes('opacity-100'))
    assert.ok(cleanShowcase.includes('img.complete') && cleanShowcase.includes('img.naturalWidth > 0'))
    assert.ok(cleanShowcase.includes('onLoad='))
    assert.ok(cleanShowcase.includes('onError='))
    assert.ok(cleanShowcase.includes('data-hover-image="true"'))
    assert.ok(cleanShowcase.includes('md:group-hover:scale-[1.03]'))

    // Zero auth session probes
    for (const [label, src] of [
      ['WhatsHotShowcase.tsx', showcaseSrc],
      ['whats-hot.ts', helperSrc],
    ] as const) {
      assert.equal(
        src.includes('/account/api/auth/session'),
        false,
        `${label} must NEVER probe /account/api/auth/session`
      )
    }

    // Homepage wires WhatsHotShowcase ONLY for What's Hot while preserving Fresh Drops & Collections
    assert.ok(homePageSrc.includes('<WhatsHotShowcase'))
    assert.ok(homePageSrc.includes('title="Fresh Drops"'))
    assert.ok(homePageSrc.includes('title="Collections"'))
  })
})
