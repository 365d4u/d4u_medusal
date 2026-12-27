import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  isColorOptionGroup,
  resolveColorSwatch,
  resolvePdpPriceState,
  shouldUseSegmentedOptionBar,
} from '../src/lib/pdp-option-swatches.ts'
import { formatPdpQuestionAnchorLabel } from '../src/lib/pdp-reviews-qa.ts'

describe('Item 139: PDP Proposal C metallic swatch & option classifiers', () => {
  it('resolveColorSwatch maps White Gold, 14K Gold, Rose Gold, Two-Tone split, Black, and returns null for unknown values', () => {
    const white = resolveColorSwatch('White Gold')
    assert.ok(white)
    assert.equal(white.kind, 'white-gold')
    assert.ok(white.background.includes('linear-gradient'))

    assert.equal(resolveColorSwatch('Silver')?.kind, 'white-gold')
    assert.equal(resolveColorSwatch('Platinum')?.kind, 'white-gold')
    assert.equal(resolveColorSwatch('Rhodium Plated')?.kind, 'white-gold')

    const gold14k = resolveColorSwatch('14K Gold')
    assert.ok(gold14k)
    assert.equal(gold14k.kind, 'yellow-gold')
    assert.equal(resolveColorSwatch('18K Yellow Gold')?.kind, 'yellow-gold')
    assert.equal(resolveColorSwatch('Gold Color')?.kind, 'yellow-gold')

    const rose = resolveColorSwatch('Rose Gold')
    assert.ok(rose)
    assert.equal(rose.kind, 'rose-gold')
    assert.equal(resolveColorSwatch('Rose Gold Color')?.kind, 'rose-gold')

    // Diagonal split two-tone finishes
    const whiteRoseTwoTone = resolveColorSwatch('White Rose Two Tone')
    assert.ok(whiteRoseTwoTone)
    assert.equal(whiteRoseTwoTone.kind, 'two-tone')
    assert.ok(
      whiteRoseTwoTone.background.includes('135deg') &&
        whiteRoseTwoTone.background.includes('#ffffff 49.5%'),
      'Two-tone swatch must render crisp diagonal split gradient'
    )

    const goldSilver = resolveColorSwatch('Gold & Silver')
    assert.ok(goldSilver)
    assert.equal(goldSilver.kind, 'two-tone')

    assert.equal(resolveColorSwatch('Two-Tone')?.kind, 'two-tone')
    assert.equal(resolveColorSwatch('Bi-Color')?.kind, 'two-tone')

    // Black / Gunmetal finishes
    const black = resolveColorSwatch('Black')
    assert.ok(black)
    assert.equal(black.kind, 'black-gold')
    assert.equal(resolveColorSwatch('Black Gold')?.kind, 'black-gold')
    assert.equal(resolveColorSwatch('Gunmetal')?.kind, 'black-gold')

    // Unrecognized / non-color values return null so UI falls back to clean pill
    assert.equal(resolveColorSwatch('Custom Enamel'), null)
    assert.equal(resolveColorSwatch('18 inches'), null)
    assert.equal(resolveColorSwatch('Size 9'), null)
    assert.equal(resolveColorSwatch(''), null)
  })

  it('isColorOptionGroup detects metal color options while protecting Base Material and sizing options', () => {
    assert.equal(
      isColorOptionGroup('Metal Color', [
        { value: 'white-gold', label: 'White Gold' },
        { value: '14k-gold', label: '14K Gold' },
        { value: 'rose-gold', label: 'Rose Gold' },
        { value: 'white-rose-two-tone', label: 'White Rose Two Tone' },
      ]),
      true
    )

    // Color option with one unrecognized custom finish still uses swatch row (>= 50% recognized)
    assert.equal(
      isColorOptionGroup('Color', [
        { value: 'white-gold', label: 'White Gold' },
        { value: 'yellow-gold', label: 'Yellow Gold' },
        { value: 'custom', label: 'Custom Finish' },
      ]),
      true
    )

    // Base Material with 925 Sterling Silver & 14K Solid Gold MUST stay segmented bar, NOT swatches
    assert.equal(
      isColorOptionGroup('Base Material', [
        { value: '925-silver', label: '925 Sterling Silver' },
        { value: '14k-solid-gold', label: '14K Solid Gold' },
      ]),
      false
    )

    // Generic title with base-material values also stays non-color
    assert.equal(
      isColorOptionGroup('Metal', [
        { value: '925-sterling-silver', label: '925 Sterling Silver' },
        { value: '14k-solid-gold', label: '14K Solid Gold' },
      ]),
      false
    )

    // Generic title with pure metal colors uses swatches
    assert.equal(
      isColorOptionGroup('Metal', [
        { value: 'white-gold', label: 'White Gold' },
        { value: 'yellow-gold', label: 'Yellow Gold' },
        { value: 'rose-gold', label: 'Rose Gold' },
      ]),
      true
    )

    // Sizes / lengths never become color swatches
    assert.equal(
      isColorOptionGroup('Chain Length', [
        { value: '18', label: '18"' },
        { value: '20', label: '20"' },
      ]),
      false
    )
  })

  it('shouldUseSegmentedOptionBar returns true only for 2-3 concise non-color options', () => {
    // 2 concise material options -> true
    assert.equal(
      shouldUseSegmentedOptionBar({
        title: 'Base Material',
        values: [
          { value: 'silver', label: '925 Sterling Silver' },
          { value: 'gold', label: '14K Solid Gold' },
        ],
      }),
      true
    )

    // 3 concise options -> true
    assert.equal(
      shouldUseSegmentedOptionBar({
        title: 'Material',
        values: [
          { value: '925', label: '925 Silver' },
          { value: '10k', label: '10K Gold' },
          { value: '14k', label: '14K Gold' },
        ],
      }),
      true
    )

    // Color options -> false (rendered as metallic circles instead)
    assert.equal(
      shouldUseSegmentedOptionBar({
        title: 'Metal Color',
        values: [
          { value: 'white', label: 'White Gold' },
          { value: 'gold', label: 'Yellow Gold' },
        ],
      }),
      false
    )

    // Single option -> false
    assert.equal(
      shouldUseSegmentedOptionBar({
        title: 'Material',
        values: [{ value: 'silver', label: '925 Sterling Silver' }],
      }),
      false
    )

    // 4+ options (e.g. ring sizes / chain lengths) -> false (clean wrap pills)
    assert.equal(
      shouldUseSegmentedOptionBar({
        title: 'Chain Length',
        values: [
          { value: '16', label: '16 in' },
          { value: '18', label: '18 in' },
          { value: '20', label: '20 in' },
          { value: '22', label: '22 in' },
        ],
      }),
      false
    )

    // Long option label (> 24 chars) -> false (prevents cramped segmented pill truncation)
    assert.equal(
      shouldUseSegmentedOptionBar({
        title: 'Stone Upgrade',
        values: [
          { value: 'std', label: 'Standard VVS Moissanite Setting' },
          { value: 'lab', label: 'GIA Certified Lab Diamonds' },
        ],
      }),
      false
    )
  })
})

describe('Item 218: PDP above-the-fold copy cleanup & Q&A anchor formatting', () => {
  it('formats top-right Q&A anchor counts as "{n} Questions", "1 Question", or "Ask a Question"', () => {
    assert.equal(formatPdpQuestionAnchorLabel(36), '36 Questions')
    assert.equal(formatPdpQuestionAnchorLabel(2), '2 Questions')
    assert.equal(formatPdpQuestionAnchorLabel(1), '1 Question')
    assert.equal(formatPdpQuestionAnchorLabel(0), 'Ask a Question')
    assert.equal(formatPdpQuestionAnchorLabel(-5), 'Ask a Question')
    assert.equal(formatPdpQuestionAnchorLabel(Number.NaN), 'Ask a Question')
  })

  it('removes forbidden hardcoded copy, craftsmanship strip, top-right Q&A anchor, and redundant Direct Concierge Channels across PDP modules (Item 218 + Item 253 P1)', () => {
    const webRoot = path.resolve(import.meta.dirname, '..')
    const pdpFiles = [
      'src/components/pdp/ProductDetailClient.tsx',
      'src/components/pdp/ProductDeferredSections.tsx',
      'src/components/pdp/ProductStickyActionBar.tsx',
      'src/app/product/[handle]/page.tsx',
      'src/lib/pdp-option-swatches.ts',
      'src/lib/pdp-sticky-bar.ts',
    ] as const

    const forbiddenPhrases = [
      'Bespoke Atelier Commission',
      'Hand-Set VVS Clarity',
      'Passes Diamond Tester',
      '365D4U Atelier Craft',
      'Every bespoke commission is individually quoted',
      'Ask Atelier',
      'data-pdp-craftsmanship-strip',
      'Direct Concierge Channels',
      'DIRECT CONCIERGE CHANNELS',
      'Email Studio',
      'Read Custom Jewelry Process',
      'data-pdp-qa-anchor',
      'ProductDiscussionCountAnchor',
    ] as const

    for (const relPath of pdpFiles) {
      const src = readFileSync(path.join(webRoot, relPath), 'utf8')
      for (const phrase of forbiddenPhrases) {
        assert.equal(
          src.includes(phrase),
          false,
          `${relPath} must NOT contain removed copy/marker "${phrase}"`
        )
      }
    }

    const detailSrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductDetailClient.tsx'),
      'utf8'
    )

    // Item 253 Proposal P1: clean eyebrow row + 4-step custom order process strip
    assert.equal(detailSrc.includes('formatPdpQuestionAnchorLabel'), false)
    assert.ok(detailSrc.includes('data-testid="pdp-eyebrow-row"'))
    assert.ok(detailSrc.includes('data-testid="pdp-custom-process-strip"'))
    assert.ok(detailSrc.includes('HOW CUSTOM ORDERS WORK'))
    assert.ok(detailSrc.includes('Full Guide →'))
    assert.ok(detailSrc.includes('href="/custom-jewelry-process"'))
    assert.ok(detailSrc.includes("label: 'Sketch'"))
    assert.equal(detailSrc.includes('2D Sketch'), false)
    assert.ok(detailSrc.includes('3D CAD'))
    assert.ok(detailSrc.includes('Crafting'))
    assert.ok(detailSrc.includes('Insured Ship'))
    assert.ok(
      detailSrc.includes(
        'bg-[#F7F6F3] border border-[#E5E2DC] rounded-xl px-4 py-3.5 sm:px-5 sm:py-4'
      )
    )
    assert.ok(detailSrc.includes('Need Custom Sizing? Ask a Question'))
    assert.ok(detailSrc.includes('href="#questions-discussion"'))
    // Item 257: custom quote CTA opens an in-place anchored ContactChannelMenuPanel (never FloatingContactWidget)
    assert.equal(detailSrc.includes('openFloatingContactWidget'), false)
    assert.ok(detailSrc.includes('ContactChannelMenuPanel'))
    assert.ok(detailSrc.includes('data-testid="pdp-custom-quote-cta"'))
    assert.ok(detailSrc.includes('notifyContactMenuOpened'))
    assert.ok(detailSrc.includes('subscribeContactMenuOpened'))
    assert.ok(detailSrc.includes('resolveAnchoredContactPopoverPlacement'))
  })
})

describe('Item 139: Pricing invariants & Proposal C structural guarantees', () => {
  it('enforces Custom Quote, Unavailable, $0.00 validity, and multi-quantity totals', () => {
    // High-Custom Quote
    const quote = resolvePdpPriceState({
      isCustomQuote: true,
      selectedVariantPrice: '100.00',
      minPrice: '50.00',
      currencyCode: 'USD',
    })
    assert.equal(quote.kind, 'custom_quote')
    assert.equal(quote.label, 'Custom Quote')
    assert.equal(quote.subtitle, null)
    assert.equal(quote.unitFormatted, null)

    // Unavailable (requires_quote: false && from_price === null) -> NEVER Custom Quote
    const unavailable = resolvePdpPriceState({
      isCustomQuote: false,
      selectedVariantPrice: null,
      minPrice: null,
      currencyCode: 'USD',
    })
    assert.equal(unavailable.kind, 'unavailable')
    assert.equal(unavailable.label, 'Unavailable')
    assert.notEqual(unavailable.label, 'Custom Quote')

    // Valid $0.00 price (!== null check)
    const zeroPrice = resolvePdpPriceState({
      isCustomQuote: false,
      selectedVariantPrice: null,
      minPrice: '0',
      currencyCode: 'USD',
    })
    assert.equal(zeroPrice.kind, 'priced')
    assert.equal(zeroPrice.unitFormatted, '$0.00')
    assert.equal(zeroPrice.totalFormatted, '$0.00')

    // Standard priced item with compareAt & qty=2
    const priced = resolvePdpPriceState({
      isCustomQuote: false,
      selectedVariantPrice: '290.00',
      selectedVariantCompareAtPrice: '590.00',
      minPrice: '290.00',
      currencyCode: 'USD',
      quantity: 2,
    })
    assert.equal(priced.kind, 'priced')
    assert.equal(priced.unitFormatted, '$290.00')
    assert.equal(priced.totalFormatted, '$580.00')
    assert.equal(priced.compareAtFormatted, '$590.00')
    assert.equal(priced.discountPercent, 51)
  })

  it('verifies Proposal C structural markers and zero session probes / zero hardcoded carats', () => {
    const webRoot = path.resolve(import.meta.dirname, '..')
    const detailSrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductDetailClient.tsx'),
      'utf8'
    )
    const swatchSrc = readFileSync(
      path.join(webRoot, 'src/lib/pdp-option-swatches.ts'),
      'utf8'
    )
    const pageSrc = readFileSync(
      path.join(webRoot, 'src/app/product/[handle]/page.tsx'),
      'utf8'
    )

    const requiredTokens = [
      'data-pdp-left-rail="true"',
      'data-pdp-color-swatch="true"',
      'data-pdp-segmented-bar="true"',
      'Hover to Zoom · Expand',
      'Need Custom Sizing? Ask a Question',
      '1.5-Year Free Warranty',
      'Insured Global Shipping',
    ]
    for (const token of requiredTokens) {
      assert.ok(
        detailSrc.includes(token),
        `ProductDetailClient.tsx must include ${token}`
      )
    }

    for (const [label, src] of [
      ['ProductDetailClient.tsx', detailSrc],
      ['pdp-option-swatches.ts', swatchSrc],
      ['product/[handle]/page.tsx', pageSrc],
    ] as const) {
      assert.equal(
        src.includes('/account/api/auth/session'),
        false,
        `${label} must NEVER probe /account/api/auth/session`
      )
      assert.equal(
        src.includes('20.15ct'),
        false,
        `${label} must NEVER hardcode 20.15ct`
      )
    }
  })

  it('Item 142: enforces flex-gap vertical rhythm (no Tailwind v4 space-y + m-0 fieldset collapse) and swatch ring clearance', () => {
    const webRoot = path.resolve(import.meta.dirname, '..')
    const detailSrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductDetailClient.tsx'),
      'utf8'
    )
    const stickySrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductStickyActionBar.tsx'),
      'utf8'
    )

    assert.ok(
      detailSrc.includes('data-pdp-option-groups="true"'),
      'ProductDetailClient.tsx must wrap option groups in a dedicated flex-col gap container'
    )
    assert.ok(
      detailSrc.includes('flex flex-wrap items-center gap-3.5 px-1 py-1'),
      'ProductDetailClient.tsx color swatch row must provide px-1 py-1 outer-ring breathing room'
    )
    assert.equal(
      detailSrc.includes('border-0 m-0 p-0 space-y-2.5'),
      false,
      'ProductDetailClient.tsx must not rely on space-y-* on m-0 fieldsets (Tailwind v4 margin collapse)'
    )
    assert.ok(
      stickySrc.includes('flex flex-col gap-5 px-4 pt-4 pb-6 sm:px-5'),
      'ProductStickyActionBar.tsx popover body must reserve pb-6 bottom breathing room above footer divider'
    )
    assert.ok(
      stickySrc.includes('flex flex-wrap items-center gap-3.5 px-1 py-1'),
      'ProductStickyActionBar.tsx popover swatch row must provide px-1 py-1 outer-ring breathing room'
    )
  })
})
