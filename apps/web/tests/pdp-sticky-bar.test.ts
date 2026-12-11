import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { resolvePdpPriceState } from '../src/lib/pdp-option-swatches.ts'
import {
  formatStickyVariantSummary,
  isPrimaryCtaScrolledPast,
  PDP_STICKY_BAR_SCROLL_PAST_BOTTOM_THRESHOLD_PX,
  resolveStickyBarAction,
  shouldShowPdpStickyBar,
} from '../src/lib/pdp-sticky-bar.ts'

describe('Item 140: PDP Sticky Bottom Action Bar visibility logic', () => {
  it('shouldShowPdpStickyBar returns true ONLY when primaryCtaScrolledPast && !footerVisible && !lightboxOpen && !cartDrawerOpen', () => {
    const booleans = [false, true] as const
    let trueCount = 0

    for (const primaryCtaScrolledPast of booleans) {
      for (const footerVisible of booleans) {
        for (const lightboxOpen of booleans) {
          for (const cartDrawerOpen of booleans) {
            const actual = shouldShowPdpStickyBar({
              primaryCtaScrolledPast,
              footerVisible,
              lightboxOpen,
              cartDrawerOpen,
            })
            const expected =
              primaryCtaScrolledPast &&
              !footerVisible &&
              !lightboxOpen &&
              !cartDrawerOpen
            assert.equal(
              actual,
              expected,
              `Mismatch for ${JSON.stringify({
                primaryCtaScrolledPast,
                footerVisible,
                lightboxOpen,
                cartDrawerOpen,
              })}`
            )
            if (actual) trueCount += 1
          }
        }
      }
    }

    assert.equal(trueCount, 1, 'Exactly one of 16 boolean combinations should show the sticky bar')
  })

  it('isPrimaryCtaScrolledPast never triggers when CTA sits below the fold at y=0 (mobile 390x844)', () => {
    assert.equal(PDP_STICKY_BAR_SCROLL_PAST_BOTTOM_THRESHOLD_PX, 88)

    // Mobile y=0: CTA is below the fold (top > 844, bottom = 1020)
    assert.equal(
      isPrimaryCtaScrolledPast({
        isIntersecting: false,
        boundingClientRect: { bottom: 1020, width: 358, height: 48 },
      }),
      false
    )

    // In viewport: intersecting
    assert.equal(
      isPrimaryCtaScrolledPast({
        isIntersecting: true,
        boundingClientRect: { bottom: 520, width: 358, height: 48 },
      }),
      false
    )

    // Even if bottom <= 88 while still marked intersecting, stays hidden
    assert.equal(
      isPrimaryCtaScrolledPast({
        isIntersecting: true,
        boundingClientRect: { bottom: 80, width: 358, height: 48 },
      }),
      false
    )

    // Scrolled past threshold (bottom === 88 and negative bottom)
    assert.equal(
      isPrimaryCtaScrolledPast({
        isIntersecting: false,
        boundingClientRect: { bottom: 88, width: 358, height: 48 },
      }),
      true
    )
    assert.equal(
      isPrimaryCtaScrolledPast({
        isIntersecting: false,
        boundingClientRect: { bottom: -120, width: 358, height: 48 },
      }),
      true
    )

    // Just below threshold (bottom = 89) -> still false
    assert.equal(
      isPrimaryCtaScrolledPast({
        isIntersecting: false,
        boundingClientRect: { bottom: 89, width: 358, height: 48 },
      }),
      false
    )

    // Zero-sized hidden element must not false-trigger
    assert.equal(
      isPrimaryCtaScrolledPast({
        isIntersecting: false,
        boundingClientRect: { bottom: 0, width: 0, height: 0 },
      }),
      false
    )
  })
})

describe('Item 140: formatStickyVariantSummary', () => {
  it('joins meaningful option values with middle dot and skips Default / Default Title noise', () => {
    assert.equal(
      formatStickyVariantSummary({
        Color: '14k Gold Color',
        Material: 'Brassmoissanites',
      }),
      '14k Gold Color · Brassmoissanites'
    )

    assert.equal(
      formatStickyVariantSummary({
        Title: 'Default Title',
        Color: 'White Gold',
        Backup: 'default',
        Blank: '   ',
      }),
      'White Gold'
    )

    assert.equal(
      formatStickyVariantSummary({
        a: 'DEFAULT',
        b: 'default title',
        c: '',
      }),
      null
    )

    assert.equal(formatStickyVariantSummary({}), null)
  })

  it('truncates long variant summaries cleanly with ellipsis without trailing separator dots', () => {
    const longSummary = formatStickyVariantSummary(
      {
        Color: 'White Rose Two Tone',
        Material: '925 Sterling Silver & VVS Moissanite',
        Length: '22 Inches',
      },
      44
    )
    assert.ok(longSummary !== null)
    assert.ok(longSummary.length <= 44, `Expected <= 44 chars, got ${longSummary.length}`)
    assert.ok(longSummary.endsWith('…'))
    assert.equal(longSummary.endsWith('·…'), false)
    assert.equal(longSummary.endsWith(' …'), false)

    // Boundary check where slice lands right on the separator
    const boundary = formatStickyVariantSummary(
      {
        Color: '14k Gold Color',
        Material: 'Brassmoissanites',
      },
      17
    )
    assert.equal(boundary, '14k Gold Color…')
  })
})

describe('Item 140: resolveStickyBarAction', () => {
  it('resolves standard / priced buyable states (in-stock, out-of-stock, submitting)', () => {
    const pricedState = resolvePdpPriceState({
      isCustomQuote: false,
      selectedVariantPrice: '290.00',
      selectedVariantCompareAtPrice: '590.00',
      minPrice: '290.00',
      currencyCode: 'USD',
      quantity: 1,
    })

    const ready = resolveStickyBarAction({
      priceState: pricedState,
      inStock: true,
      isSubmitting: false,
      formattedTotal: pricedState.totalFormatted,
    })
    assert.deepEqual(ready, {
      kind: 'add_to_bag',
      desktopLabel: 'Add to Bag — $290.00',
      mobileLabel: 'Add to Bag',
      disabled: false,
    })

    // Also supports explicit { kind: 'standard' }
    const standardExplicit = resolveStickyBarAction({
      priceState: { kind: 'standard' },
      inStock: true,
      isSubmitting: false,
      formattedTotal: '$580.00',
    })
    assert.deepEqual(standardExplicit, {
      kind: 'add_to_bag',
      desktopLabel: 'Add to Bag — $580.00',
      mobileLabel: 'Add to Bag',
      disabled: false,
    })

    // Submitting
    const submitting = resolveStickyBarAction({
      priceState: pricedState,
      inStock: true,
      isSubmitting: true,
      formattedTotal: '$290.00',
    })
    assert.deepEqual(submitting, {
      kind: 'add_to_bag',
      desktopLabel: 'Adding...',
      mobileLabel: 'Adding...',
      disabled: true,
    })

    // Out of stock
    const outOfStock = resolveStickyBarAction({
      priceState: pricedState,
      inStock: false,
      isSubmitting: false,
      formattedTotal: '$290.00',
    })
    assert.deepEqual(outOfStock, {
      kind: 'add_to_bag',
      desktopLabel: 'Out of Stock',
      mobileLabel: 'Out of Stock',
      disabled: true,
    })
  })

  it('resolves high-custom quote strictly without price or Add to Bag, and unavailable to Ask Atelier', () => {
    const customQuoteState = resolvePdpPriceState({
      isCustomQuote: true,
      selectedVariantPrice: '100.00',
      minPrice: '50.00',
      currencyCode: 'USD',
    })

    const customAction = resolveStickyBarAction({
      priceState: customQuoteState,
      inStock: false,
      isSubmitting: false,
      formattedTotal: '$100.00',
    })
    assert.deepEqual(customAction, {
      kind: 'custom_quote',
      desktopLabel: 'Request a Custom Quote',
      mobileLabel: 'Request Quote',
      disabled: false,
    })
    assert.equal(customAction.desktopLabel.includes('$'), false)
    assert.equal(customAction.desktopLabel.includes('Add to Bag'), false)

    const unavailableState = resolvePdpPriceState({
      isCustomQuote: false,
      selectedVariantPrice: null,
      minPrice: null,
      currencyCode: 'USD',
    })
    const unavailableAction = resolveStickyBarAction({
      priceState: unavailableState,
      inStock: false,
      isSubmitting: false,
      formattedTotal: null,
    })
    assert.deepEqual(unavailableAction, {
      kind: 'unavailable',
      desktopLabel: 'Ask Atelier',
      mobileLabel: 'Ask Atelier',
      disabled: false,
    })
  })
})

describe('Item 140: Structural, accessibility & security guarantees', () => {
  it('verifies zero /account/api/auth/session probes and strict tabIndex / aria-hidden guards', () => {
    const webRoot = path.resolve(import.meta.dirname, '..')
    const helperSrc = readFileSync(
      path.join(webRoot, 'src/lib/pdp-sticky-bar.ts'),
      'utf8'
    )
    const barSrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductStickyActionBar.tsx'),
      'utf8'
    )
    const detailSrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductDetailClient.tsx'),
      'utf8'
    )

    for (const [name, src] of [
      ['pdp-sticky-bar.ts', helperSrc],
      ['ProductStickyActionBar.tsx', barSrc],
      ['ProductDetailClient.tsx', detailSrc],
    ] as const) {
      assert.equal(
        src.includes('/account/api/auth/session'),
        false,
        `${name} must NEVER probe /account/api/auth/session`
      )
    }

    const requiredBarTokens = [
      'data-pdp-sticky-bar="true"',
      'data-pdp-sticky-visible={visible ? \'true\' : \'false\'}',
      'aria-hidden={!visible}',
      'const tabIndex = visible ? 0 : -1',
      'z-[40]',
      'pb-[env(safe-area-inset-bottom,0px)]',
      'motion-reduce:transition-none',
    ]
    for (const token of requiredBarTokens) {
      assert.ok(
        barSrc.includes(token),
        `ProductStickyActionBar.tsx must include ${token}`
      )
    }

    // Every <button and <Link interactive element inside ProductStickyActionBar must wire tabIndex={tabIndex}
    const interactiveTags = barSrc.match(/<(?:button|Link)\b[\s\S]*?>/g) ?? []
    assert.ok(
      interactiveTags.length >= 6,
      `Expected interactive controls in sticky bar, found ${interactiveTags.length}`
    )
    for (const tag of interactiveTags) {
      assert.ok(
        tag.includes('tabIndex={tabIndex}'),
        `Every interactive element in ProductStickyActionBar must bind tabIndex={tabIndex}: ${tag}`
      )
    }

    // Verify ProductDetailClient wires buy-box anchor, footer & CTA observers, and cartDrawerOpen collision guard
    for (const token of [
      'id="pdp-buy-box"',
      'ref={primaryCtaRef}',
      'drawerOpen: cartDrawerOpen',
      'shouldShowPdpStickyBar',
      '<ProductStickyActionBar',
    ]) {
      assert.ok(
        detailSrc.includes(token),
        `ProductDetailClient.tsx must include ${token}`
      )
    }
  })
})
