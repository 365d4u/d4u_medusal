import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import {
  formatCustomProductPricingDisplay,
  type StoreCustomProductPricing,
} from '../../../packages/contracts/src/custom-product-pricing.ts'
import {
  projectCanonicalProductDetail,
  projectHydratedWishlistProduct,
  projectProductDetail,
} from '../src/lib/catalog-api.ts'
import {
  buildProductJsonLd,
  parseStoreCustomProductPricing,
  resolveCustomProductPricingDisplay,
} from '../src/lib/custom-product-pricing.ts'
import { resolvePdpPriceState } from '../src/lib/pdp-option-swatches.ts'
import { resolveStickyBarAction } from '../src/lib/pdp-sticky-bar.ts'
import { projectProductCard } from '../src/lib/storefront-api.ts'
import { resolveWhatsHotPriceDisplay } from '../src/lib/whats-hot.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

const PRICING_RANGE_DEPOSIT: StoreCustomProductPricing = {
  pricing_mode: 'custom_quote',
  currency_code: 'usd',
  deposit_cents: 10000,
  estimated_total_min_cents: 95000,
  estimated_total_max_cents: 150000,
  estimated_price_note:
    'Final quote depends on stone size, gold karat (14K/18K), and bail engraving.',
  self_serve_deposit_enabled: true,
}

const PRICING_SINGLE_DEPOSIT: StoreCustomProductPricing = {
  pricing_mode: 'custom_quote',
  currency_code: 'usd',
  deposit_cents: 10000,
  estimated_total_min_cents: 120000,
  estimated_total_max_cents: 120000,
  estimated_price_note: '<script>window.__item233Xss = true</script>Includes 3D CAD approval.',
  self_serve_deposit_enabled: false,
}

const PRICING_SINGLE_NO_DEPOSIT: StoreCustomProductPricing = {
  pricing_mode: 'custom_quote',
  currency_code: 'usd',
  deposit_cents: null,
  estimated_total_min_cents: 120000,
  estimated_total_max_cents: 120000,
  estimated_price_note: 'Crafted to your exact specifications in 3–4 weeks.',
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

const PRICING_QUOTE_ONLY: StoreCustomProductPricing = {
  pricing_mode: 'custom_quote',
  currency_code: 'usd',
  deposit_cents: null,
  estimated_total_min_cents: null,
  estimated_total_max_cents: null,
  estimated_price_note: null,
  self_serve_deposit_enabled: false,
}

const MOCK_JEWELRY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800">
  <defs>
    <radialGradient id="g" cx="50%" cy="42%" r="58%">
      <stop offset="0%" stop-color="#262626"/>
      <stop offset="100%" stop-color="#0B0B0B"/>
    </radialGradient>
  </defs>
  <rect width="800" height="800" fill="url(#g)"/>
  <circle cx="400" cy="360" r="150" fill="none" stroke="#E5E5E5" stroke-width="14"/>
  <polygon points="400,230 470,360 400,490 330,360" fill="none" stroke="#FFFFFF" stroke-width="10"/>
  <text x="400" y="615" text-anchor="middle" fill="#D4D4D4" font-family="sans-serif" font-size="24" letter-spacing="8">365D4U ATELIER</text>
</svg>`

describe('Item 233 Wave 2B: Unit & Contract invariants (DTO pass-through, shared formatter, JSON-LD, architecture)', () => {
  it('validates and strips non-public fields via packages/contracts while degrading safely on standard/legacy/malformed payloads', () => {
    const parsedWithAudit = parseStoreCustomProductPricing({
      ...PRICING_RANGE_DEPOSIT,
      product_id: 'prod_secret',
      updated_by: 'staff_1',
      updated_at: '2026-12-15T00:00:00.000Z',
    })
    assert.deepEqual(parsedWithAudit, PRICING_RANGE_DEPOSIT)
    assert.equal(
      'updated_by' in (parsedWithAudit as unknown as Record<string, unknown>),
      false
    )

    assert.equal(
      parseStoreCustomProductPricing({
        pricing_mode: 'standard',
        currency_code: 'USD',
        deposit_cents: null,
        estimated_total_min_cents: null,
        estimated_total_max_cents: null,
        estimated_price_note: null,
        self_serve_deposit_enabled: false,
      }),
      null
    )
    assert.equal(parseStoreCustomProductPricing(null), null)
    assert.equal(parseStoreCustomProductPricing(undefined), null)
    // Invalid range (min > max) safely degrades to null
    assert.equal(
      parseStoreCustomProductPricing({
        pricing_mode: 'custom_quote',
        currency_code: 'USD',
        deposit_cents: 10000,
        estimated_total_min_cents: 200000,
        estimated_total_max_cents: 100000,
        estimated_price_note: null,
        self_serve_deposit_enabled: false,
      }),
      null
    )
  })

  it('matches packages/contracts#formatCustomProductPricingDisplay 1:1 across all 5 custom combinations', () => {
    const cases: Array<{
      name: string
      pricing: StoreCustomProductPricing
      kind: 'range' | 'single' | 'deposit_only' | 'quote_only'
      primary: string
      secondary: string
      depositLabel: string | null
      creditNote: string | null
    }> = [
      {
        name: 'range + deposit',
        pricing: PRICING_RANGE_DEPOSIT,
        kind: 'range',
        primary: 'Est. $950 – $1,500',
        secondary: '$100 deposit to start',
        depositLabel: 'Start with $100 Deposit',
        creditNote: '100% credited toward your final piece',
      },
      {
        name: 'single + deposit',
        pricing: PRICING_SINGLE_DEPOSIT,
        kind: 'single',
        primary: 'Est. $1,200',
        secondary: '$100 deposit to start',
        depositLabel: 'Start with $100 Deposit',
        creditNote: '100% credited toward your final piece',
      },
      {
        name: 'single without deposit',
        pricing: PRICING_SINGLE_NO_DEPOSIT,
        kind: 'single',
        primary: 'Est. $1,200',
        secondary: 'Made to order · Request a quote',
        depositLabel: null,
        creditNote: null,
      },
      {
        name: 'deposit only (legacy 671 default)',
        pricing: PRICING_DEPOSIT_ONLY,
        kind: 'deposit_only',
        primary: 'Custom Quote',
        secondary: 'Start with $100 deposit',
        depositLabel: 'Start with $100 Deposit',
        creditNote: '100% credited toward your final piece',
      },
      {
        name: 'quote only (all blank)',
        pricing: PRICING_QUOTE_ONLY,
        kind: 'quote_only',
        primary: 'Custom Quote',
        secondary: 'Made to order · Request a quote',
        depositLabel: null,
        creditNote: null,
      },
    ]

    for (const c of cases) {
      const contractDisplay = formatCustomProductPricingDisplay(c.pricing)
      const webDisplay = resolveCustomProductPricingDisplay(c.pricing)
      assert.deepEqual(webDisplay, contractDisplay, `${c.name}: must match contracts verbatim`)
      assert.equal(webDisplay?.kind, c.kind, c.name)
      assert.equal(webDisplay?.primary_label, c.primary, c.name)
      assert.equal(webDisplay?.card_secondary_label, c.secondary, c.name)
      assert.equal(webDisplay?.deposit_label, c.depositLabel, c.name)
      assert.equal(webDisplay?.deposit_credit_note, c.creditNote, c.name)

      const whatsHot = resolveWhatsHotPriceDisplay({
        requiresQuote: true,
        customPricing: c.pricing,
        price: null,
        compareAtPrice: null,
        currencyCode: 'USD',
        hasFromPrefix: false,
        isFlashSale: false,
        sale: null,
      })
      assert.equal(whatsHot.kind, 'custom_quote', c.name)
      assert.equal(whatsHot.primaryText, c.primary, c.name)
      assert.equal(whatsHot.secondaryText, c.secondary, c.name)

      const pdpState = resolvePdpPriceState({
        isCustomQuote: true,
        customPricing: c.pricing,
        selectedVariantPrice: null,
        minPrice: null,
        currencyCode: 'USD',
      })
      assert.equal(pdpState.kind, 'custom_quote', c.name)
      assert.equal(pdpState.label, c.primary, c.name)
      assert.deepEqual(pdpState.customPricingDisplay, contractDisplay, c.name)
      assert.equal(pdpState.estimatedPriceNote, c.pricing.estimated_price_note, c.name)

      // Stage 1 sticky bar CTA stays strictly Request a Custom Quote even when self_serve_deposit_enabled is true
      const stickyAction = resolveStickyBarAction({
        priceState: pdpState,
        inStock: true,
        isSubmitting: false,
      })
      assert.deepEqual(stickyAction, {
        kind: 'custom_quote',
        desktopLabel: 'Request a Custom Quote',
        mobileLabel: 'Request Quote',
        disabled: false,
      })
    }
  })

  it('passes custom_pricing through projectProductCard, projectCanonicalProductDetail, projectProductDetail, and projectHydratedWishlistProduct without affecting standard items', () => {
    const customCard = projectProductCard({
      id: 'prod_custom_card',
      handle: 'custom-pendant',
      title: 'Bespoke Diamond Pendant',
      from_price: null,
      compare_at_price: null,
      currency_code: 'USD',
      has_price_range: false,
      requires_quote: true,
      custom_pricing: PRICING_RANGE_DEPOSIT,
      is_ready_to_ship: false,
      in_stock: false,
    })
    assert.ok(customCard)
    assert.equal(customCard.requiresQuote, true)
    assert.equal(customCard.price, null)
    assert.deepEqual(customCard.customPricing, PRICING_RANGE_DEPOSIT)

    // Standard product with custom_pricing: null or pricing_mode: 'standard' stays unaffected
    const standardCard = projectProductCard({
      id: 'prod_std_card',
      handle: 'cuban-chain',
      title: '12mm Cuban Chain',
      from_price: '290.00',
      compare_at_price: '590.00',
      currency_code: 'USD',
      has_price_range: true,
      requires_quote: false,
      custom_pricing: {
        pricing_mode: 'standard',
        currency_code: 'usd',
        deposit_cents: null,
        estimated_total_min_cents: null,
        estimated_total_max_cents: null,
        estimated_price_note: null,
        self_serve_deposit_enabled: false,
      },
      is_ready_to_ship: true,
      in_stock: true,
    })
    assert.ok(standardCard)
    assert.equal(standardCard.requiresQuote, false)
    assert.equal(standardCard.price, '290.00')
    assert.equal(standardCard.customPricing, null)

    // Fail-closed: contract-violating requires_quote: false + custom_pricing.pricing_mode === 'custom_quote' is rejected
    assert.equal(
      projectProductCard({
        id: 'prod_conflict_card',
        handle: 'conflict-card',
        title: 'Conflicting Quote Card',
        from_price: '100.00',
        currency_code: 'USD',
        requires_quote: false,
        custom_pricing: PRICING_DEPOSIT_ONLY,
        in_stock: true,
      }),
      null
    )
    assert.equal(
      projectHydratedWishlistProduct({
        id: 'prod_conflict_wish',
        handle: 'conflict-wish',
        title: 'Conflicting Wishlist Piece',
        requires_quote: false,
        custom_pricing: PRICING_DEPOSIT_ONLY,
        variants: [
          {
            id: 'var_conflict',
            title: 'Default',
            calculated_price: { calculated_amount: 100, currency_code: 'usd' },
          },
        ],
      }),
      null
    )
    assert.equal(
      projectCanonicalProductDetail(
        {
          id: 'prod_conflict_pdp',
          sales_channel_id: 'sc_default',
          region_id: 'reg_usd',
          handle: 'conflict-pdp',
          title: 'Conflicting Canonical PDP',
          subtitle: null,
          thumbnail: 'https://img.365d4u.com/conflict.jpg',
          hover_image: null,
          currency_code: 'usd',
          from_price: '100.00',
          compare_at_price: null,
          has_price_range: false,
          is_ready_to_ship: false,
          requires_quote: false,
          custom_pricing: PRICING_DEPOSIT_ONLY,
          in_stock: true,
          sale: null,
          rating_avg: null,
          review_count: 0,
          category_handles: ['high-custom'],
          created_at: '2026-01-01T00:00:00.000Z',
          description: '',
          specifications: '',
          media: [{ type: 'image', url: 'https://img.365d4u.com/conflict.jpg' }],
          options: [],
          categories: [{ id: 'pcat_hc', handle: 'high-custom', name: 'High Custom' }],
          tags: [],
          variants: [
            {
              id: 'var_conflict_100',
              title: 'Default',
              sku: 'CONF-100',
              options: [],
              price: '100.00',
              compare_at_price: null,
              in_stock: true,
              sale: null,
            },
          ],
        },
        { id: 'reg_usd', name: 'US', currency_code: 'usd' }
      ),
      null
    )
    assert.equal(
      projectProductDetail(
        {
          id: 'prod_conflict_native',
          handle: 'conflict-native',
          title: 'Conflicting Native PDP',
          requires_quote: false,
          custom_pricing: PRICING_DEPOSIT_ONLY,
        },
        [
          {
            id: 'var_conflict_50',
            title: 'Default',
            calculated_price: { calculated_amount: 50, currency_code: 'usd' },
          },
        ]
      ),
      null
    )

    // Belt-and-suspenders: even an in-memory conflicting object never yields Add to Bag or Offer.price
    const conflictPdpState = resolvePdpPriceState({
      isCustomQuote: false,
      customPricing: PRICING_DEPOSIT_ONLY,
      selectedVariantPrice: '100.00',
      minPrice: '100.00',
      currencyCode: 'USD',
    })
    assert.equal(conflictPdpState.kind, 'custom_quote')
    assert.equal(
      resolveStickyBarAction({
        priceState: conflictPdpState,
        inStock: true,
        isSubmitting: false,
      }).kind,
      'custom_quote'
    )
    assert.equal(
      'offers' in
        buildProductJsonLd({
          title: 'Conflicting In-Memory Piece',
          subtitle: null,
          media: [],
          isCustomQuote: false,
          customPricing: PRICING_DEPOSIT_ONLY,
          currencyCode: 'USD',
          minPrice: '100.00',
          maxPrice: '100.00',
          variants: [{ inStock: true }],
        }),
      false
    )

    // Unmigrated legacy quote card without custom_pricing degrades cleanly to null
    const legacyQuoteCard = projectProductCard({
      id: 'prod_legacy_quote',
      handle: 'legacy-quote',
      title: 'Legacy Custom Piece',
      from_price: null,
      requires_quote: true,
      currency_code: 'USD',
    })
    assert.ok(legacyQuoteCard)
    assert.equal(legacyQuoteCard.requiresQuote, true)
    assert.equal(legacyQuoteCard.customPricing, null)

    // Canonical PDP projection
    const canonicalDetail = projectCanonicalProductDetail(
      {
        id: 'prod_custom_pdp',
        sales_channel_id: 'sc_default',
        region_id: 'reg_usd',
        handle: 'custom-pendant',
        title: 'Bespoke Diamond Pendant',
        subtitle: null,
        thumbnail: 'https://img.365d4u.com/pendant.jpg',
        hover_image: null,
        currency_code: 'usd',
        from_price: null,
        compare_at_price: null,
        has_price_range: false,
        is_ready_to_ship: false,
        requires_quote: true,
        custom_pricing: PRICING_RANGE_DEPOSIT,
        in_stock: false,
        sale: null,
        rating_avg: null,
        review_count: 0,
        category_handles: ['high-custom'],
        created_at: '2026-01-01T00:00:00.000Z',
        description: '',
        specifications: '',
        media: [{ type: 'image', url: 'https://img.365d4u.com/pendant.jpg' }],
        options: [],
        categories: [{ id: 'pcat_hc', handle: 'high-custom', name: 'High Custom' }],
        tags: [],
        variants: [],
      },
      { id: 'reg_usd', name: 'US', currency_code: 'usd' }
    )
    assert.ok(canonicalDetail)
    assert.equal(canonicalDetail.isCustomQuote, true)
    assert.deepEqual(canonicalDetail.customPricing, PRICING_RANGE_DEPOSIT)

    // Legacy Store product detail + wishlist hydration pass custom_pricing
    const legacyDetail = projectProductDetail(
      {
        id: 'prod_store_native',
        handle: 'native-custom',
        title: 'Native Custom Piece',
        requires_quote: true,
        custom_pricing: PRICING_DEPOSIT_ONLY,
      },
      []
    )
    assert.ok(legacyDetail)
    assert.equal(legacyDetail.isCustomQuote, true)
    assert.deepEqual(legacyDetail.customPricing, PRICING_DEPOSIT_ONLY)

    const hydratedWishlist = projectHydratedWishlistProduct({
      id: 'prod_wish_custom',
      handle: 'wish-custom',
      title: 'Saved Custom Pendant',
      requires_quote: true,
      custom_pricing: PRICING_SINGLE_DEPOSIT,
      variants: [],
    })
    assert.ok(hydratedWishlist)
    assert.equal(hydratedWishlist.requiresQuote, true)
    assert.deepEqual(hydratedWishlist.customPricing, PRICING_SINGLE_DEPOSIT)
  })

  it('strictly prevents starter deposits ($50/$100) or misleading Offer.price from entering Schema.org Product JSON-LD', () => {
    for (const pricing of [
      PRICING_RANGE_DEPOSIT,
      PRICING_SINGLE_DEPOSIT,
      PRICING_SINGLE_NO_DEPOSIT,
      PRICING_DEPOSIT_ONLY,
      PRICING_QUOTE_ONLY,
      { ...PRICING_DEPOSIT_ONLY, deposit_cents: 5000 },
    ]) {
      const jsonLd = buildProductJsonLd({
        title: 'Custom Iced Lion Medallion',
        subtitle: '14K Solid Gold & VVS Diamonds',
        media: [{ type: 'image', url: 'https://img.365d4u.com/lion.jpg' }],
        isCustomQuote: true,
        customPricing: pricing,
        currencyCode: 'USD',
        minPrice: '50.00', // Even if a stale price were passed, quote mode must omit offers
        maxPrice: '100.00',
        variants: [{ inStock: true }],
      })

      assert.equal(jsonLd['@type'], 'Product')
      assert.equal('offers' in jsonLd, false, 'Custom quote JSON-LD must never emit offers')
      const serialized = JSON.stringify(jsonLd)
      assert.equal(serialized.includes('"price"'), false)
      assert.equal(serialized.includes('"lowPrice"'), false)
      assert.equal(serialized.includes('deposit'), false)
    }

    // Belt-and-suspenders: pricing_mode === 'custom_quote' suppresses offers even if isCustomQuote was false
    const modeGuarded = buildProductJsonLd({
      title: 'Guarded Custom Piece',
      subtitle: null,
      media: [],
      isCustomQuote: false,
      customPricing: PRICING_DEPOSIT_ONLY,
      currencyCode: 'USD',
      minPrice: '100.00',
      maxPrice: '100.00',
      variants: [{ inStock: true }],
    })
    assert.equal('offers' in modeGuarded, false)

    // Standard product keeps normal Offer / AggregateOffer untouched
    const standardSingle = buildProductJsonLd({
      title: '12mm Cuban Chain',
      subtitle: 'VVS Moissanite',
      media: [{ type: 'image', url: 'https://img.365d4u.com/chain.jpg' }],
      isCustomQuote: false,
      customPricing: null,
      currencyCode: 'USD',
      minPrice: '290.00',
      maxPrice: '290.00',
      variants: [{ inStock: true }],
    })
    assert.deepEqual(standardSingle.offers, {
      '@type': 'Offer',
      priceCurrency: 'USD',
      price: '290.00',
      availability: 'https://schema.org/InStock',
    })

    const standardRange = buildProductJsonLd({
      title: 'Cuban Bracelet',
      subtitle: null,
      media: [],
      isCustomQuote: false,
      customPricing: null,
      currencyCode: 'USD',
      minPrice: '190.00',
      maxPrice: '450.00',
      variants: [{ inStock: false }],
    })
    assert.deepEqual(standardRange.offers, {
      '@type': 'AggregateOffer',
      priceCurrency: 'USD',
      lowPrice: '190.00',
      highPrice: '450.00',
      availability: 'https://schema.org/OutOfStock',
    })
  })

  it('enforces zero backdrop-blur, shared contract delegation, and safe plain-text rendering across modified files', () => {
    const files = [
      'src/lib/custom-product-pricing.ts',
      'src/components/catalog/WaterfallProductCard.tsx',
      'src/components/storefront/ProductCard.tsx',
      'src/components/storefront/EditorialShowcaseCard.tsx',
      'src/components/pdp/ProductDetailClient.tsx',
      'src/components/pdp/ProductStickyActionBar.tsx',
      'src/app/product/[handle]/page.tsx',
    ]

    for (const relPath of files) {
      const src = readFileSync(path.join(WEB_ROOT, relPath), 'utf8')
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1')
      assert.equal(
        /backdrop-blur|backdropFilter/.test(stripped),
        false,
        `${relPath} must not introduce backdrop-blur`
      )
    }

    const helperSrc = readFileSync(
      path.join(WEB_ROOT, 'src/lib/custom-product-pricing.ts'),
      'utf8'
    )
    assert.ok(
      helperSrc.includes('packages/contracts/src/custom-product-pricing.ts'),
      'Web helper must delegate directly to packages/contracts/src/custom-product-pricing.ts'
    )
    assert.ok(helperSrc.includes('formatCustomProductPricingDisplay'))
  })
})

describe('Item 233 Wave 2B: Real Next.js + Playwright Chromium regressions (cards, PDP, sticky bar, JSON-LD, 1440px & 390px)', () => {
  let upstream: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let page: Page | null = null
  let workspace: string | null = null
  let origin = ''

  const CATALOG_FIXTURES = [
    {
      id: 'prod_item233_range_deposit',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'bespoke-diamond-lion-medallion',
      title: 'Bespoke Diamond Lion Medallion',
      subtitle: 'Custom 3D CAD Sculpt · Hand-Set VVS Stones',
      thumbnail: 'https://img.365d4u.com/item233-lion.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      custom_pricing: PRICING_RANGE_DEPOSIT,
      in_stock: false,
      sale: null,
      rating_avg: 5,
      review_count: 14,
      category_handles: ['high-custom', 'custom-pendants'],
      created_at: '2026-12-10T00:00:00.000Z',
    },
    {
      id: 'prod_item233_single_deposit',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'custom-script-nameplate-pendant',
      title: 'Custom Script Nameplate Pendant',
      subtitle: null,
      thumbnail: 'https://img.365d4u.com/item233-script.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      custom_pricing: PRICING_SINGLE_DEPOSIT,
      in_stock: false,
      sale: null,
      rating_avg: null,
      review_count: 0,
      category_handles: ['high-custom'],
      created_at: '2026-12-09T00:00:00.000Z',
    },
    {
      id: 'prod_item233_single_no_deposit',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'bespoke-crest-signet-ring',
      title: 'Bespoke Crest Signet Ring',
      subtitle: null,
      thumbnail: 'https://img.365d4u.com/item233-signet.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      custom_pricing: PRICING_SINGLE_NO_DEPOSIT,
      in_stock: false,
      sale: null,
      rating_avg: null,
      review_count: 0,
      category_handles: ['high-custom'],
      created_at: '2026-12-08T00:00:00.000Z',
    },
    {
      id: 'prod_item233_deposit_only',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'legacy-migrated-portrait-pendant',
      title: 'Custom Portrait Photo Pendant',
      subtitle: null,
      thumbnail: 'https://img.365d4u.com/item233-portrait.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      custom_pricing: PRICING_DEPOSIT_ONLY,
      in_stock: false,
      sale: null,
      rating_avg: null,
      review_count: 0,
      category_handles: ['high-custom'],
      created_at: '2026-12-07T00:00:00.000Z',
    },
    {
      id: 'prod_item233_quote_only',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'atelier-one-of-one-crown-chain',
      title: 'Atelier One-of-One Crown Chain',
      subtitle: null,
      thumbnail: 'https://img.365d4u.com/item233-crown.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      custom_pricing: PRICING_QUOTE_ONLY,
      in_stock: false,
      sale: null,
      rating_avg: null,
      review_count: 0,
      category_handles: ['high-custom'],
      created_at: '2026-12-06T00:00:00.000Z',
    },
    {
      id: 'prod_item233_cents_range',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'bespoke-fractional-pendant',
      title: 'Bespoke Diamond Cluster Pendant',
      subtitle: null,
      thumbnail: 'https://img.365d4u.com/item233-cluster.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      custom_pricing: {
        pricing_mode: 'custom_quote' as const,
        currency_code: 'usd' as const,
        deposit_cents: 10000,
        estimated_total_min_cents: 129999,
        estimated_total_max_cents: 159999,
        estimated_price_note: null,
        self_serve_deposit_enabled: false,
      },
      in_stock: false,
      sale: null,
      rating_avg: 4.9,
      review_count: 7,
      category_handles: ['high-custom'],
      created_at: '2026-12-05T12:00:00.000Z',
    },
    {
      id: 'prod_item233_high_ticket_range',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'bespoke-high-ticket-diamond-chain',
      title: 'High-Ticket 18K VVS Diamond Chain',
      subtitle: null,
      thumbnail: 'https://img.365d4u.com/item233-highticket.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      custom_pricing: {
        pricing_mode: 'custom_quote' as const,
        currency_code: 'usd' as const,
        deposit_cents: 10000,
        estimated_total_min_cents: 1250095,
        estimated_total_max_cents: 1850099,
        estimated_price_note: null,
        self_serve_deposit_enabled: false,
      },
      in_stock: false,
      sale: null,
      rating_avg: 5,
      review_count: 9,
      category_handles: ['high-custom'],
      created_at: '2026-12-05T06:00:00.000Z',
    },
    {
      id: 'prod_item233_standard',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: '12mm-emerald-cuban-chain',
      title: '12mm Emerald Cut Cuban Chain',
      subtitle: 'Ready to Ship · Hand-Set VVS Moissanite',
      thumbnail: 'https://img.365d4u.com/item233-cuban.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: '290.00',
      compare_at_price: '590.00',
      has_price_range: false,
      is_ready_to_ship: true,
      requires_quote: false,
      custom_pricing: null,
      in_stock: true,
      sale: null,
      rating_avg: 4.9,
      review_count: 28,
      category_handles: ['chains', 'ready-to-ship'],
      created_at: '2026-12-05T00:00:00.000Z',
    },
  ]

  const LONG_UNBROKEN_NOTE = 'A'.repeat(240)

  function buildDetailResponse(handle: string) {
    if (handle === 'custom-long-note-with-deposit') {
      return {
        region: { id: 'reg_usd', name: 'US', currency_code: 'usd' },
        product: {
          ...CATALOG_FIXTURES[0],
          id: 'prod_item233_long_note_deposit',
          handle,
          title: 'Bespoke Diamond Medallion (240-Char Note + Deposit)',
          custom_pricing: {
            ...PRICING_RANGE_DEPOSIT,
            estimated_price_note: LONG_UNBROKEN_NOTE,
          },
          description: '<p>Custom medallion.</p>',
          specifications: '',
          media: [{ type: 'image', url: CATALOG_FIXTURES[0].thumbnail }],
          options: [],
          categories: [{ id: 'pcat_hc', handle: 'high-custom', name: 'High Custom' }],
          tags: [],
          variants: [],
        },
      }
    }
    if (handle === 'custom-long-note-no-deposit') {
      return {
        region: { id: 'reg_usd', name: 'US', currency_code: 'usd' },
        product: {
          ...CATALOG_FIXTURES[2],
          id: 'prod_item233_long_note_no_deposit',
          handle,
          title: 'Bespoke Crest Ring (240-Char Note, No Deposit)',
          custom_pricing: {
            ...PRICING_SINGLE_NO_DEPOSIT,
            estimated_price_note: LONG_UNBROKEN_NOTE,
          },
          description: '<p>Custom signet ring.</p>',
          specifications: '',
          media: [{ type: 'image', url: CATALOG_FIXTURES[2].thumbnail }],
          options: [],
          categories: [{ id: 'pcat_hc', handle: 'high-custom', name: 'High Custom' }],
          tags: [],
          variants: [],
        },
      }
    }
    if (handle === 'conflicting-upstream-quote-piece') {
      return {
        region: { id: 'reg_usd', name: 'US', currency_code: 'usd' },
        product: {
          ...CATALOG_FIXTURES[3],
          id: 'prod_item233_conflict',
          handle,
          title: 'Conflicting Upstream Custom Piece',
          requires_quote: false,
          from_price: '100.00',
          in_stock: true,
          custom_pricing: PRICING_DEPOSIT_ONLY,
          description: '<p>Should fail closed.</p>',
          specifications: '',
          media: [{ type: 'image', url: CATALOG_FIXTURES[3].thumbnail }],
          options: [{ id: 'opt_def', title: 'Size', values: ['Standard'] }],
          categories: [{ id: 'pcat_hc', handle: 'high-custom', name: 'High Custom' }],
          tags: [],
          variants: [
            {
              id: 'var_conflict_100',
              title: 'Standard',
              sku: 'CONF-100',
              options: [{ option_id: 'opt_def', value: 'Standard' }],
              price: '100.00',
              compare_at_price: null,
              in_stock: true,
              sale: null,
            },
          ],
        },
      }
    }

    const card = CATALOG_FIXTURES.find((p) => p.handle === handle)
    if (!card) return null
    const isStd = !card.requires_quote
    return {
      region: { id: 'reg_usd', name: 'US', currency_code: 'usd' },
      product: {
        ...card,
        description:
          '<p>Individually engineered in our fine jewelry atelier with 3D CAD wax approval and micro-pave hand setting.</p><p>Every piece ships insured worldwide with our 1.5-year craftsmanship warranty.</p>',
        specifications:
          '<p>Metal options: 925 Sterling Silver, 14K / 18K Solid Gold. Stone options: VVS Moissanite or Lab/Natural Diamonds.</p>',
        media: [
          { type: 'image', url: card.thumbnail },
          { type: 'image', url: `${card.thumbnail}?v=2` },
        ],
        options: isStd ? [{ id: 'opt_len', title: 'Length', values: ['20 Inch'] }] : [],
        categories: isStd
          ? [{ id: 'pcat_chains', handle: 'chains', name: 'Chains' }]
          : [{ id: 'pcat_hc', handle: 'high-custom', name: 'High Custom' }],
        tags: [],
        variants: isStd
          ? [
              {
                id: 'var_std_20',
                title: '20 Inch',
                sku: 'CUBAN-20',
                options: [{ option_id: 'opt_len', value: '20 Inch' }],
                price: '290.00',
                compare_at_price: '590.00',
                in_stock: true,
                sale: null,
              },
            ]
          : [],
      },
    }
  }

  before(async () => {
    upstream = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      res.setHeader('Content-Type', 'application/json')

      if (url.pathname === '/store/catalog/context') {
        res.end(
          JSON.stringify({
            region: { id: 'reg_usd', name: 'US', currency_code: 'usd', countries: [] },
            sales_channel_ids: ['sc_default'],
            default_sales_channel_id: 'sc_default',
          })
        )
        return
      }

      if (url.pathname === '/store/catalog/products') {
        const idsParam = url.searchParams.get('ids')
        let list = CATALOG_FIXTURES
        if (idsParam) {
          const wanted = new Set(idsParam.split(','))
          list = CATALOG_FIXTURES.filter((p) => wanted.has(p.id))
        }
        res.end(
          JSON.stringify({
            products: list,
            count: list.length,
            limit: Number(url.searchParams.get('limit') || 24),
            offset: Number(url.searchParams.get('offset') || 0),
          })
        )
        return
      }

      if (url.pathname.startsWith('/store/catalog/products/')) {
        const handle = decodeURIComponent(
          url.pathname.slice('/store/catalog/products/'.length)
        )
        const payload = buildDetailResponse(handle)
        if (!payload) {
          res.statusCode = 404
          res.end(JSON.stringify({ message: 'Not found' }))
          return
        }
        res.end(JSON.stringify(payload))
        return
      }

      if (url.pathname === '/store/shared-wishlist/11111111-1111-4111-8111-111111111111') {
        res.end(
          JSON.stringify({
            ids: CATALOG_FIXTURES.map((x) => x.id),
          })
        )
        return
      }

      if (url.pathname === '/store/product-categories') {
        res.end(
          JSON.stringify({
            product_categories: [
              {
                id: 'pcat_hc',
                handle: 'high-custom',
                name: 'High Custom',
                parent_category_id: null,
                category_children: [],
              },
              {
                id: 'pcat_chains',
                handle: 'chains',
                name: 'Chains',
                parent_category_id: null,
                category_children: [],
              },
            ],
          })
        )
        return
      }

      if (url.pathname === '/store/legacy') {
        const action = url.searchParams.get('action')
        if (action === 'reviews') {
          res.end(JSON.stringify({ total: 0, current_page: 1, max_pages: 1, reviews: [] }))
          return
        }
        if (action === 'product_reviews') {
          res.end(JSON.stringify({ total: 0, current_page: 1, max_pages: 1, reviews: [] }))
          return
        }
        if (action === 'homepage_settings') {
          res.end(
            JSON.stringify({
              data: {
                hot_tags: [{ id: 'tag_bespoke', name: 'Bespoke', slug: 'bespoke', count: 5 }],
                collections: [],
                top_ads: [],
              },
            })
          )
          return
        }
        res.end(JSON.stringify({}))
        return
      }

      if (url.pathname === '/store/tracking/events' && req.method === 'POST') {
        res.statusCode = 202
        res.end(JSON.stringify({ event_id: 'mock_evt', queued: false }))
        return
      }

      res.statusCode = 404
      res.end(JSON.stringify({ message: 'Not found' }))
    })

    await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', resolve))
    const upstreamPort = (upstream.address() as AddressInfo).port
    const upstreamOrigin = `http://127.0.0.1:${upstreamPort}`

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      MEDUSA_BACKEND_URL: upstreamOrigin,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: upstreamOrigin,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item233',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item233',
      STOREFRONT_COOKIE_SECRET: 'item233_test_secret_at_least_32_characters_long',
      APP_ORIGIN: 'http://127.0.0.1',
      NEXT_PUBLIC_SITE_URL: 'http://127.0.0.1',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
    }

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM233_USE_BUILD !== '1') {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item233-'))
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
        await cp(path.join(WEB_ROOT, file), path.join(cwd, file), { recursive: true })
      }
      await promisify(execFile)(process.execPath, [cli, 'build'], { cwd, env })
    }

    const server = spawn(process.execPath, [cli, 'start', '-H', '127.0.0.1', '-p', '0'], {
      cwd,
      env,
    })
    nextProc = server
    origin = await new Promise<string>((resolve, reject) => {
      let output = ''
      const timeout = setTimeout(() => reject(new Error(output)), 20000)
      server.once('exit', () => {
        clearTimeout(timeout)
        reject(new Error(output))
      })
      server.once('error', reject)
      server.stderr.on('data', (chunk) => {
        output += chunk
      })
      server.stdout.on('data', (chunk) => {
        output += chunk
        const local = output.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (local && output.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(local[0])
        }
      })
    })

    browser = await chromium.launch()
  })

  after(async () => {
    await page?.close().catch(() => {})
    await browser?.close().catch(() => {})
    if (nextProc?.pid && nextProc.exitCode == null && nextProc.signalCode == null) {
      const stopped = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      const force = setTimeout(() => nextProc?.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(force)
    }
    if (upstream) {
      await new Promise<void>((resolve) => upstream!.close(() => resolve()))
    }
    if (workspace) {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  const consoleErrors: string[] = []
  const pageErrors: string[] = []

  beforeEach(async () => {
    consoleErrors.length = 0
    pageErrors.length = 0
    await page?.close().catch(() => {})
    page = await browser!.newPage({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    page.setDefaultTimeout(10000)
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text())
      }
    })
    page.on('pageerror', (err) => {
      pageErrors.push(err.message)
    })
    await page.route('**/*', (route) => {
      const url = route.request().url()
      if (url.startsWith(origin)) {
        void route.continue()
        return
      }
      if (url.includes('img.365d4u.com') || url.includes('img.3654u.top')) {
        void route.fulfill({
          status: 200,
          contentType: 'image/svg+xml',
          body: MOCK_JEWELRY_SVG,
        })
        return
      }
      void route.abort()
    })
  })

  async function assertLayoutHygiene(p: Page, label: string) {
    const metrics = await p.evaluate(() => {
      const docOverflow =
        document.documentElement.scrollWidth - window.innerWidth
      let backdropBlurCount = 0
      for (const el of document.querySelectorAll('main *')) {
        const style = window.getComputedStyle(el)
        if (
          (style.backdropFilter && style.backdropFilter !== 'none') ||
          ((style as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter &&
            (style as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter !== 'none')
        ) {
          backdropBlurCount += 1
        }
      }
      return { docOverflow, backdropBlurCount }
    })
    assert.ok(
      metrics.docOverflow <= 0,
      `${label}: expected zero horizontal overflow, got ${metrics.docOverflow}px`
    )
    assert.equal(
      metrics.backdropBlurCount,
      0,
      `${label}: expected zero backdrop-blur elements inside main`
    )
    assert.deepEqual(pageErrors, [], `${label}: unexpected pageerrors`)
    assert.deepEqual(consoleErrors, [], `${label}: unexpected console errors`)
  }

  it('opens the floating contact menu from waterfall quote labels without navigating the card', async () => {
    const p = page!
    const panel = p.getByTestId('floating-contact-panel')
    const card = p.locator('[data-waterfall-card="prod_item233_quote_only"]')
    const trigger = card.getByRole('link', { name: /Request a quote for Atelier/ })
    for (const [path, width] of [['/shop', 1440], ['/product-category/high-custom', 390], ['/search?q=custom', 390]] as const) {
      await p.setViewportSize({ width, height: 900 })
      await p.goto(path, { waitUntil: 'networkidle' })
      await trigger.waitFor({ state: 'visible' })
      const listingUrl = p.url()
      assert.equal(await trigger.getAttribute('href'), '/contact')
      assert.equal(await card.locator('a a, a button').count(), 0)
      assert.equal((await trigger.innerText()).trim(), 'Request a quote')
      assert.equal((await card.innerText()).match(/quote/gi)?.length, 1)
      assert.equal(await card.locator('[data-card-price-secondary]').innerText(), 'Made to order')
      await trigger.click()
      await panel.waitFor({ state: 'visible' })
      assert.equal(p.url(), listingUrl)
      await p.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
      await p.waitForFunction(() => document.activeElement?.matches('[data-floating-contact-external-trigger]'))
      await trigger.press('Enter')
      await panel.waitFor({ state: 'visible' })
      await p.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
      assert.equal(p.url(), listingUrl)
      await assertLayoutHygiene(p, path)
    }

    const contactLink = 'a[href="/contact"]'
    const linkFor = (kind: string) => p.locator(`[data-waterfall-card="prod_item233_${kind}"] ${contactLink}`)
    assert.equal(await linkFor('standard').count(), 0)
    assert.equal(await linkFor('range_deposit').count(), 0)
    assert.equal((await linkFor('deposit_only').innerText()).trim(), 'Request a quote')
    assert.equal((await linkFor('single_no_deposit').innerText()).trim(), 'Request a quote')

    // Hit-test the real title and photo, including the stretched product link.
    for (const selector of ['h3', 'img']) {
      const element = card.locator(selector).first()
      await element.scrollIntoViewIfNeeded()
      const href = await element.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
          ?.closest('a')?.getAttribute('href')
      })
      assert.equal(href, '/product/atelier-one-of-one-crown-chain')
    }
  })

  it('renders stratified custom pricing across /shop waterfall cards, / homepage editorial cards, and /share-collection grid cards with zero overflow on 1440px and 390px', async () => {
    const p = page!
    const expectedCards: Array<{
      id: string
      primary: string
      secondary: string
      kind: string
    }> = [
      {
        id: 'prod_item233_range_deposit',
        primary: 'Est. $950 – $1,500',
        secondary: '$100 deposit to start',
        kind: 'range',
      },
      {
        id: 'prod_item233_single_deposit',
        primary: 'Est. $1,200',
        secondary: '$100 deposit to start',
        kind: 'single',
      },
      {
        id: 'prod_item233_single_no_deposit',
        primary: 'Est. $1,200',
        secondary: 'Request a quote',
        kind: 'single',
      },
      {
        id: 'prod_item233_deposit_only',
        primary: 'Request a quote',
        secondary: 'Start with $100 deposit',
        kind: 'deposit_only',
      },
      {
        id: 'prod_item233_quote_only',
        primary: 'Request a quote',
        secondary: 'Made to order',
        kind: 'quote_only',
      },
      {
        id: 'prod_item233_cents_range',
        primary: 'Est. $1,299.99 – $1,599.99',
        secondary: '$100 deposit to start',
        kind: 'range',
      },
      {
        id: 'prod_item233_high_ticket_range',
        primary: 'Est. $12,500.95 – $18,500.99',
        secondary: '$100 deposit to start',
        kind: 'range',
      },
    ]

    // 1. /shop desktop (1440x900)
    await p.goto('/shop', { waitUntil: 'networkidle' })
    for (const item of expectedCards) {
      const card = p.locator(`[data-waterfall-card="${item.id}"]`).first()
      await card.waitFor({ state: 'visible' })
      assert.equal(
        (await card.locator('[data-card-price-primary="true"]').textContent())?.trim(),
        item.primary
      )
      assert.equal(
        (await card.locator('[data-card-price-secondary="true"]').textContent())?.trim(),
        item.secondary
      )
      assert.equal(
        await card.locator(`[data-custom-pricing-kind="${item.kind}"]`).count(),
        1
      )
      // Never present starter deposit as a bare retail price "$100.00"
      const cardText = (await card.textContent()) ?? ''
      assert.equal(cardText.includes('$100.00'), false)
    }
    const stdCard = p.locator('[data-waterfall-card="prod_item233_standard"]').first()
    await stdCard.waitFor({ state: 'visible' })
    const stdText = (await stdCard.textContent()) ?? ''
    assert.ok(stdText.includes('$290.00'))
    assert.ok(stdText.includes('$590.00'))
    assert.equal(await stdCard.locator('[data-custom-pricing-kind]').count(), 0)
    await assertLayoutHygiene(p, '/shop 1440x900')

    // 2. /shop narrow mobile viewports (360x800 & 390x844): assert ZERO price truncation (`scrollWidth <= clientWidth`)
    async function assertNoPriceTruncation(viewportLabel: string, cardSelector: string) {
      const violations = await p.evaluate((selector) => {
        const issues: string[] = []
        const cards = document.querySelectorAll(selector)
        for (const card of cards) {
          const primary = card.querySelector<HTMLElement>('[data-card-price-primary="true"]')
          const secondary = card.querySelector<HTMLElement>('[data-card-price-secondary="true"]')
          if (primary && primary.scrollWidth > primary.clientWidth) {
            issues.push(
              `primary truncated (${primary.textContent?.trim()}): scrollWidth=${primary.scrollWidth} > clientWidth=${primary.clientWidth}`
            )
          }
          if (secondary && secondary.scrollWidth > secondary.clientWidth) {
            issues.push(
              `secondary truncated (${secondary.textContent?.trim()}): scrollWidth=${secondary.scrollWidth} > clientWidth=${secondary.clientWidth}`
            )
          }
          const waterfallFooter = card.closest<HTMLElement>('[data-waterfall-card] > div:last-child')
          if (waterfallFooter && waterfallFooter.scrollHeight > waterfallFooter.clientHeight) {
            issues.push(
              `waterfall footer vertically clipped (${primary?.textContent?.trim()} / ${secondary?.textContent?.trim()}): scrollHeight=${waterfallFooter.scrollHeight} > clientHeight=${waterfallFooter.clientHeight}`
            )
          }
        }
        return { count: cards.length, issues }
      }, cardSelector)
      assert.ok(violations.count > 0, `${viewportLabel}: expected matching custom cards`)
      assert.deepEqual(
        violations.issues,
        [],
        `${viewportLabel}: price text must not truncate on narrow viewports`
      )
    }

    for (const vp of [
      { width: 360, height: 800, name: '/shop 360x800' },
      { width: 390, height: 844, name: '/shop 390x844' },
    ]) {
      await p.setViewportSize({ width: vp.width, height: vp.height })
      await p.goto('/shop', { waitUntil: 'networkidle' })
      await p.locator('[data-waterfall-card="prod_item233_range_deposit"]').first().waitFor({ state: 'visible' })
      await assertNoPriceTruncation(vp.name, '[data-waterfall-card] [data-custom-pricing-kind]')
      await assertLayoutHygiene(p, vp.name)
    }

    // 3. /share-collection (ProductCard grid): verify 1440x900, 390x844, and 360x800 zero truncation
    await p.setViewportSize({ width: 1440, height: 900 })
    await p.goto('/share-collection?token=11111111-1111-4111-8111-111111111111', {
      waitUntil: 'networkidle',
    })
    await p.locator('[data-custom-pricing-kind="range"]').first().waitFor({ state: 'visible' })
    const shareText = (await p.locator('main').first().textContent()) ?? ''
    assert.ok(shareText.includes('Est. $950 – $1,500'))
    assert.ok(shareText.includes('$100 deposit to start'))
    assert.ok(shareText.includes('Start with $100 deposit'))
    assert.equal(await p.locator('main [data-custom-pricing-kind="quote_only"] [data-card-price-secondary]').first().innerText(), 'Made to order')
    assert.ok(shareText.includes('$290.00'))
    await assertNoPriceTruncation('/share-collection 1440x900', 'main a [data-custom-pricing-kind]')
    await assertLayoutHygiene(p, '/share-collection 1440x900')

    for (const vp of [
      { width: 390, height: 844, name: '/share-collection 390x844' },
      { width: 360, height: 800, name: '/share-collection 360x800' },
    ]) {
      await p.setViewportSize({ width: vp.width, height: vp.height })
      await p.goto('/share-collection?token=11111111-1111-4111-8111-111111111111', {
        waitUntil: 'networkidle',
      })
      await p.locator('[data-custom-pricing-kind="range"]').first().waitFor({ state: 'visible' })
      await assertNoPriceTruncation(vp.name, 'main a [data-custom-pricing-kind]')
      await assertLayoutHygiene(p, vp.name)
    }

    // 4. /search & /product-category/high-custom (WaterfallProductCard)
    await p.setViewportSize({ width: 1440, height: 900 })
    await p.goto('/search?q=custom', { waitUntil: 'networkidle' })
    await p.locator('[data-waterfall-card="prod_item233_range_deposit"]').first().waitFor({ state: 'visible' })
    await assertLayoutHygiene(p, '/search 1440x900')

    await p.goto('/product-category/high-custom', { waitUntil: 'networkidle' })
    await p.locator('[data-waterfall-card="prod_item233_deposit_only"]').first().waitFor({ state: 'visible' })
    await assertLayoutHygiene(p, '/product-category/high-custom 1440x900')

    // 5. Homepage / (EditorialShowcaseCard shelves)
    await p.goto('/', { waitUntil: 'networkidle' })
    const editorialRange = p.locator('[data-editorial-card] [data-custom-pricing-kind="range"]').first()
    await editorialRange.waitFor({ state: 'visible' })
    assert.equal(
      (await editorialRange.locator('[data-card-price-primary="true"]').textContent())?.trim(),
      'Est. $950 – $1,500'
    )
    assert.equal(
      (await editorialRange.locator('[data-card-price-secondary="true"]').textContent())?.trim(),
      '$100 deposit to start'
    )
    await assertLayoutHygiene(p, '/ homepage 1440x900')
  })

  it('serves one set of Open Graph properties in the crawler head and no commerce tags on deposit PDPs', async () => {
    for (const handle of ['12mm-emerald-cuban-chain', 'legacy-migrated-portrait-pendant']) {
      const res = await fetch(`${origin}/product/${handle}`, {
        headers: { 'User-Agent': 'facebookexternalhit/1.1' },
      })
      assert.equal(res.status, 200)
      const html = await res.text()
      const head = html.match(/<head>([\s\S]*?)<\/head>/)?.[1]
      assert.ok(head)
      const standard = handle === '12mm-emerald-cuban-chain'
      const expected: Record<string, string> = {
        'og:type': standard ? 'product' : 'website',
        'og:url': `https://www.365d4u.com/product/${handle}`,
      }
      if (standard) {
        expected['product:retailer_item_id'] = 'var_std_20'
        expected['product:price:amount'] = '290.00'
        expected['product:price:currency'] = 'USD'
        expected['product:availability'] = 'in stock'
      } else {
        assert.doesNotMatch(html, /<meta (?:property|name)="product:/)
      }
      for (const key of ['og:title', 'og:image', ...Object.keys(expected)]) {
        assert.equal(html.match(new RegExp(`<meta (?:property|name)="${key}"`, 'g'))?.length, 1, key)
        const value: string | undefined = head.match(
          new RegExp(`<meta property="${key}" content="([^"]+)"`)
        )?.[1]
        assert.ok(value, key)
        if (key in expected) assert.equal(value, expected[key], key)
      }
    }
  })

  it('renders all 5 custom PDP combinations + standard PDP, sticky action bar, XSS-safe note, and safe JSON-LD across 1440px and 390px', async () => {
    const p = page!

    // 1. Range + Deposit + Note + self_serve_deposit_enabled:true (Item 297 enables Pay Deposit primary CTA alongside in-place Request a Custom Quote)
    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    const pdpPrice = p.locator('[data-testid="pdp-price"]').first()
    await pdpPrice.waitFor({ state: 'visible' })
    assert.equal((await pdpPrice.textContent())?.trim(), 'Est. $950 – $1,500')
    assert.equal(
      (await p.locator('[data-testid="pdp-custom-deposit-label"]').first().textContent())?.trim(),
      'Start with $100 deposit · 100% credited'
    )
    assert.equal(
      (await p.locator('[data-testid="pdp-custom-deposit-credit-note"]').first().textContent())?.trim(),
      '100% credited'
    )
    assert.equal(
      (await p.locator('[data-testid="pdp-custom-price-note"]').first().textContent())?.trim(),
      PRICING_RANGE_DEPOSIT.estimated_price_note
    )
    // Eligible custom piece renders Pay $100 Deposit to Start primary CTA + secondary Request a Custom Quote opening anchored ContactChannelMenuPanel in place (NEVER opens FloatingContactWidget, ZERO Add to Bag)
    await p.getByTestId('floating-contact-trigger').waitFor({ state: 'visible' })
    await p.waitForFunction(
      () => document.querySelectorAll('div[hidden][id^="S:"]').length === 0
    )
    const depositCta = p
      .locator('main button[data-testid="pdp-self-serve-deposit-cta"]:visible')
      .filter({ hasText: 'Pay $100 Deposit to Start' })
    await depositCta.waitFor({ state: 'visible' })
    assert.equal(await depositCta.count(), 1)
    const quoteCta = p
      .locator('main button[data-testid="pdp-custom-quote-cta"]:visible')
      .filter({ hasText: 'Request a Custom Quote' })
    await quoteCta.waitFor({ state: 'visible' })
    assert.equal(await quoteCta.count(), 1)
    assert.equal(await quoteCta.getAttribute('aria-haspopup'), 'dialog')
    assert.equal(await quoteCta.getAttribute('aria-expanded'), 'false')
    assert.equal(await p.locator('main button', { hasText: /Add to Bag/i }).count(), 0)
    await quoteCta.click()
    await p.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })
    assert.equal(
      await p.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'false',
      'Request a Custom Quote must keep FloatingContactWidget collapsed'
    )
    assert.equal(
      await p.getByTestId('pdp-custom-quote-more-options').getAttribute('href'),
      '/contact'
    )
    await p.keyboard.press('Escape')
    await p.waitForFunction(
      () => document.querySelector('[data-testid="pdp-custom-quote-panel"]') === null
    )

    // Verify JSON-LD has NO offers / deposit amount
    const rangeJsonLdRaw = await p.locator('script[type="application/ld+json"]').first().textContent()
    assert.ok(rangeJsonLdRaw)
    const rangeJsonLd = JSON.parse(rangeJsonLdRaw) as Record<string, unknown>
    assert.equal(rangeJsonLd['@type'], 'Product')
    assert.equal('offers' in rangeJsonLd, false)
    assert.equal(rangeJsonLdRaw.includes('100'), false)

    await assertLayoutHygiene(p, 'PDP range+deposit 1440x900')

    // Optional visual capture for manual design inspection
    const screenshotPath = process.env.ITEM233_SCREENSHOT_PATH
    if (screenshotPath) {
      await p.screenshot({ path: screenshotPath, fullPage: false })
    }

    // Scroll down to trigger desktop sticky bar
    await p.evaluate(() => {
      const footer = document.querySelector('footer')
      if (footer) {
        const spacer = document.createElement('div')
        spacer.style.height = '1400px'
        footer.parentElement?.insertBefore(spacer, footer)
      }
      window.scrollTo(0, 950)
      window.dispatchEvent(new Event('scroll'))
    })
    const stickyBar = p.locator('[data-pdp-sticky-bar="true"]')
    await p.waitForFunction(() => {
      const el = document.querySelector('[data-pdp-sticky-bar="true"]')
      return el?.getAttribute('data-pdp-sticky-visible') === 'true'
    })
    assert.equal(
      (await stickyBar.locator('[data-pdp-sticky-price="true"]').textContent())?.trim(),
      'Est. $950 – $1,500'
    )
    assert.equal(
      (await stickyBar.locator('[data-pdp-sticky-deposit="true"]').textContent())?.trim(),
      '$100 deposit to start'
    )
    assert.equal(
      (await stickyBar.locator('[data-pdp-sticky-cta="true"]').textContent())?.trim(),
      'Get Price'
    )

    // Mobile 390x844 check for range+deposit PDP & mobile sticky bar
    await p.setViewportSize({ width: 390, height: 844 })
    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await p.locator('[data-testid="pdp-price"]').first().waitFor({ state: 'visible' })
    await p.evaluate(() => {
      const footer = document.querySelector('footer')
      if (footer) {
        const spacer = document.createElement('div')
        spacer.style.height = '1400px'
        footer.parentElement?.insertBefore(spacer, footer)
      }
      window.scrollTo(0, 950)
      window.dispatchEvent(new Event('scroll'))
    })
    await p.waitForFunction(() => {
      const el = document.querySelector('[data-pdp-sticky-bar="true"]')
      return el?.getAttribute('data-pdp-sticky-visible') === 'true'
    })
    assert.equal(
      (await stickyBar.locator('[data-pdp-sticky-price-mobile="true"]').textContent())?.trim(),
      'Est. $950 – $1,500'
    )
    assert.equal(
      (await stickyBar.locator('[data-pdp-sticky-deposit-mobile="true"]').textContent())?.trim(),
      '$100 deposit to start'
    )
    const mobileStickyQuoteCta = stickyBar.locator('[data-pdp-sticky-cta-mobile="true"]')
    assert.equal((await mobileStickyQuoteCta.textContent())?.trim(), 'Get Price')
    await mobileStickyQuoteCta.click()
    await p.getByTestId('pdp-sticky-quote-panel').waitFor({ state: 'visible' })
    assert.equal(
      await p.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'false',
      'Mobile sticky Request Quote must NOT open FloatingContactWidget'
    )
    await assertLayoutHygiene(p, 'PDP range+deposit 390x844')
    await p.keyboard.press('Escape')
    await p.waitForFunction(
      () => document.querySelector('[data-testid="pdp-sticky-quote-panel"]') === null
    )

    // 2. Single + Deposit + XSS plain-text note check
    await p.setViewportSize({ width: 1440, height: 900 })
    await p.goto('/product/custom-script-nameplate-pendant', { waitUntil: 'networkidle' })
    assert.equal(
      (await p.locator('[data-testid="pdp-price"]').first().textContent())?.trim(),
      'Est. $1,200'
    )
    assert.equal(
      (await p.locator('[data-testid="pdp-custom-deposit-label"]').first().textContent())?.trim(),
      'Start with $100 deposit · 100% credited'
    )
    assert.equal(
      (await p.locator('[data-testid="pdp-custom-price-note"]').first().textContent())?.trim(),
      PRICING_SINGLE_DEPOSIT.estimated_price_note
    )
    const xssFired = await p.evaluate(
      () => (window as unknown as { __item233Xss?: boolean }).__item233Xss === true
    )
    assert.equal(xssFired, false, 'estimated_price_note must be rendered strictly as plain text')

    // 3. Single without Deposit + Note
    await p.goto('/product/bespoke-crest-signet-ring', { waitUntil: 'networkidle' })
    assert.equal(
      (await p.locator('[data-testid="pdp-price"]').first().textContent())?.trim(),
      'Est. $1,200'
    )
    assert.equal(await p.locator('[data-testid="pdp-custom-deposit-card"]').count(), 0)
    assert.equal(
      (await p.locator('[data-testid="pdp-custom-price-note"]').first().textContent())?.trim(),
      PRICING_SINGLE_NO_DEPOSIT.estimated_price_note
    )

    // 4. Deposit-only (671 legacy migrated default)
    await p.goto('/product/legacy-migrated-portrait-pendant', { waitUntil: 'networkidle' })
    assert.equal(
      (await p.locator('[data-testid="pdp-price"]').first().textContent())?.trim(),
      'Custom Quote'
    )
    assert.equal(
      (await p.locator('[data-testid="pdp-custom-deposit-label"]').first().textContent())?.trim(),
      'Start with $100 deposit · 100% credited'
    )
    assert.equal(
      (await p.locator('[data-testid="pdp-custom-deposit-credit-note"]').first().textContent())?.trim(),
      '100% credited'
    )
    const depositOnlyJsonLd = JSON.parse(
      (await p.locator('script[type="application/ld+json"]').first().textContent()) ?? '{}'
    ) as Record<string, unknown>
    assert.equal('offers' in depositOnlyJsonLd, false)

    // 5. Quote-only (all blank)
    await p.goto('/product/atelier-one-of-one-crown-chain', { waitUntil: 'networkidle' })
    assert.equal(
      (await p.locator('[data-testid="pdp-price"]').first().textContent())?.trim(),
      'Custom Quote'
    )
    assert.equal(await p.locator('[data-testid="pdp-custom-deposit-card"]').count(), 0)
    assert.equal(await p.locator('[data-testid="pdp-custom-price-note"]').count(), 0)

    // 6. Standard product untouched (retail price, Add to Bag, Offer JSON-LD)
    await p.goto('/product/12mm-emerald-cuban-chain', { waitUntil: 'networkidle' })
    assert.equal(
      (await p.locator('[data-testid="pdp-price"]').first().textContent())?.trim(),
      '$290.00'
    )
    assert.equal(await p.locator('[data-testid="pdp-custom-deposit-card"]').count(), 0)
    assert.ok((await p.locator('main button', { hasText: /Add to Bag/i }).count()) >= 1)
    const stdJsonLd = JSON.parse(
      (await p.locator('script[type="application/ld+json"]').first().textContent()) ?? '{}'
    ) as Record<string, unknown>
    assert.deepEqual(stdJsonLd.offers, {
      '@type': 'Offer',
      url: 'https://www.365d4u.com/product/12mm-emerald-cuban-chain',
      priceCurrency: 'USD',
      price: '290.00',
      itemCondition: 'https://schema.org/NewCondition',
      availability: 'https://schema.org/InStock',
    })
    await assertLayoutHygiene(p, 'PDP standard 1440x900')

    // 7. Extreme 240-char unbroken estimated_price_note on 390x844 (both with-deposit and no-deposit branches)
    await p.setViewportSize({ width: 390, height: 844 })
    for (const handle of [
      'custom-long-note-with-deposit',
      'custom-long-note-no-deposit',
    ]) {
      await p.goto(`/product/${handle}`, { waitUntil: 'networkidle' })
      const noteEl = p.locator('[data-testid="pdp-custom-price-note"]').first()
      await noteEl.waitFor({ state: 'visible' })
      assert.equal((await noteEl.textContent())?.trim(), LONG_UNBROKEN_NOTE)
      const noteBox = await noteEl.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }))
      assert.ok(
        noteBox.scrollWidth <= noteBox.clientWidth + 1,
        `${handle}: 240-char unbroken note overflowed its box (${noteBox.scrollWidth} > ${noteBox.clientWidth})`
      )
      await assertLayoutHygiene(p, `PDP ${handle} 390x844`)
    }

    // 8. End-to-end fail-closed test: conflicting upstream requires_quote:false + custom_quote NEVER renders Add to Bag or Offer.price
    await p.setViewportSize({ width: 1440, height: 900 })
    await p.goto('/product/conflicting-upstream-quote-piece', { waitUntil: 'networkidle' })
    const mainText = (await p.locator('main').first().textContent()) ?? ''
    assert.ok(
      mainText.includes('Unable to Load Product Details Right Now'),
      'Conflicting upstream payload must fail closed to unavailable detail screen'
    )
    assert.equal(await p.locator('main button', { hasText: /Add to Bag/i }).count(), 0)
    assert.equal(await p.locator('script[type="application/ld+json"]').count(), 0)
  })
})
