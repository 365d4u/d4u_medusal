import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  buildCraftsmanshipHighlights,
  DEFAULT_ATELIER_CRAFTSMANSHIP_HIGHLIGHTS,
  isColorOptionGroup,
  resolveColorSwatch,
  resolvePdpPriceState,
  shouldUseSegmentedOptionBar,
} from '../src/lib/pdp-option-swatches.ts'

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

describe('Item 139: Truthful dynamic craftsmanship highlights', () => {
  it('extracts real carat weight ONLY when explicitly present in that product specs/description', () => {
    const withRealCarat = buildCraftsmanshipHighlights({
      title: '1.5-inch Fully Iced 360° Cross Pendant',
      specificationBlocks: [
        {
          type: 'kv',
          rows: [
            { label: 'Stone', value: 'VVS D-Clarity Moissanite' },
            { label: 'Carat Weight', value: '20.15ct' },
            { label: 'Metal', value: '925 Sterling Silver' },
          ],
        },
      ],
    })
    assert.ok(withRealCarat.summary.includes('VVS D-Clarity Moissanite'))
    assert.ok(withRealCarat.summary.includes('Passes Diamond Tester'))
    assert.ok(withRealCarat.summary.includes('20.15ct Total'))

    // Real Medusa option values like "Brassmoissanites" / "S925 Silver Moissanites" also classify cleanly
    const withCompoundMoissanite = buildCraftsmanshipHighlights({
      title: '1.5-inch Fully Iced 360° Cross Pendant',
      optionGroups: [
        {
          id: 'opt_mat',
          title: 'Material',
          values: [
            { value: 'brassmoissanites', label: 'Brassmoissanites' },
            { value: 's925-silver-moissanites', label: 'S925 Silver Moissanites' },
          ],
        },
      ],
      specificationBlocks: [
        { type: 'paragraph', text: 'Total stone weight: 20.15ct' },
      ],
    })
    assert.ok(withCompoundMoissanite.summary.includes('Moissanite'))
    assert.ok(withCompoundMoissanite.summary.includes('Passes Diamond Tester'))
    assert.ok(withCompoundMoissanite.summary.includes('20.15ct Total'))

    // Unrelated product without carat weight MUST NEVER contain hardcoded "20.15ct"
    const unrelatedChain = buildCraftsmanshipHighlights({
      title: '12mm Miami Cuban Link Chain',
      descriptionBlocks: [
        {
          type: 'paragraph',
          text: 'Hand-set VVS Moissanite Cuban chain crafted in 925 Sterling Silver.',
        },
      ],
    })
    assert.equal(unrelatedChain.summary.includes('20.15ct'), false)
    assert.ok(unrelatedChain.summary.includes('VVS Moissanite'))
    assert.ok(unrelatedChain.summary.includes('Passes Diamond Tester'))
    assert.ok(unrelatedChain.summary.includes('925 Sterling Silver'))
  })

  it('falls back cleanly to truthful brand atelier promise when specs are sparse and never falsely claims diamond tester on CZ', () => {
    const sparse = buildCraftsmanshipHighlights({
      title: 'Signature Minimalist Signet Ring',
    })
    assert.equal(
      sparse.summary,
      DEFAULT_ATELIER_CRAFTSMANSHIP_HIGHLIGHTS.join(' · ')
    )
    assert.equal(sparse.summary.includes('20.15ct'), false)

    const czPiece = buildCraftsmanshipHighlights({
      title: 'Classic Tennis Bracelet',
      specificationBlocks: [
        {
          type: 'kv',
          rows: [{ label: 'Stone', value: '5A Cubic Zirconia' }],
        },
      ],
    })
    assert.ok(czPiece.summary.includes('5A Cubic Zirconia'))
    assert.equal(czPiece.summary.includes('Passes Diamond Tester'), false)
    assert.equal(czPiece.summary.includes('20.15ct'), false)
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
    assert.equal(quote.subtitle, 'Bespoke Atelier Commission')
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
      'data-pdp-craftsmanship-strip="true"',
      'Hover to Zoom · Expand',
      'Need Custom Sizing? Ask Atelier',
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
