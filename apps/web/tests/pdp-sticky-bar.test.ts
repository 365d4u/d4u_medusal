import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { resolvePdpPriceState } from '../src/lib/pdp-option-swatches.ts'
import {
  evaluateStickyTrigger,
  formatStickyVariantSummary,
  getFallbackHeaderBottomPx,
  isPrimaryCtaScrolledPast,
  PDP_STICKY_BAR_CTA_TOP_BUFFER_PX,
  PDP_STICKY_BAR_MAIN_STAGE_BOTTOM_BUFFER_PX,
  PDP_STICKY_BAR_MIN_SCROLL_Y,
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

describe('Item 141: Upgraded seamless trigger math (evaluateStickyTrigger)', () => {
  it('always returns false at scrollY <= 40 on both desktop and mobile', () => {
    assert.equal(PDP_STICKY_BAR_MIN_SCROLL_Y, 40)
    assert.equal(PDP_STICKY_BAR_CTA_TOP_BUFFER_PX, 48)
    assert.equal(PDP_STICKY_BAR_MAIN_STAGE_BOTTOM_BUFFER_PX, 24)

    for (const scrollY of [0, 10, 40]) {
      assert.equal(
        evaluateStickyTrigger({
          scrollY,
          headerBottomPx: 170,
          ctaRect: { top: 100, bottom: 148, height: 48 },
          mainStageRect: { top: -200, bottom: 100, height: 500 },
          isCompactViewport: false,
        }),
        false
      )
      assert.equal(
        evaluateStickyTrigger({
          scrollY,
          headerBottomPx: 120,
          ctaRect: { top: 80, bottom: 128, height: 48 },
          mainStageRect: { top: -400, bottom: 80, height: 358 },
          isCompactViewport: true,
        }),
        false
      )
    }
  })

  it('desktop triggers immediately when primary CTA top edge enters headerBottomPx + 48 (e.g. scrollY ~460)', () => {
    // 1440x900: headerBottom = 170, CTA starts at top ~614.
    // At scrollY = 390 -> ctaRect.top = 279 (> 218): still hidden
    assert.equal(
      evaluateStickyTrigger({
        scrollY: 390,
        headerBottomPx: 170,
        ctaRect: { top: 279, bottom: 327, height: 48 },
        mainStageRect: { top: -148, bottom: 445, height: 593 },
        isCompactViewport: false,
      }),
      false
    )

    // At scrollY = 460 -> ctaRect.top = 209 (<= 170 + 48 = 218): immediately visible while hero photo is still ~35-50% in view
    assert.equal(
      evaluateStickyTrigger({
        scrollY: 460,
        headerBottomPx: 170,
        ctaRect: { top: 209, bottom: 257, height: 48 },
        mainStageRect: { top: -218, bottom: 375, height: 593 },
        isCompactViewport: false,
      }),
      true
    )

    // Boundary exact match (170 + 48 = 218) -> true, and 219 -> false
    assert.equal(
      evaluateStickyTrigger({
        scrollY: 451,
        headerBottomPx: 170,
        ctaRect: { top: 218, bottom: 266, height: 48 },
        mainStageRect: { top: -209, bottom: 384, height: 593 },
        isCompactViewport: false,
      }),
      true
    )
    assert.equal(
      evaluateStickyTrigger({
        scrollY: 450,
        headerBottomPx: 170,
        ctaRect: { top: 219, bottom: 267, height: 48 },
        mainStageRect: { top: -208, bottom: 385, height: 593 },
        isCompactViewport: false,
      }),
      false
    )

    // Zero-height hidden CTA must not false-trigger
    assert.equal(
      evaluateStickyTrigger({
        scrollY: 500,
        headerBottomPx: 170,
        ctaRect: { top: 0, bottom: 0, height: 0 },
        mainStageRect: { top: -500, bottom: 100, height: 600 },
        isCompactViewport: false,
      }),
      false
    )
  })

  it('mobile triggers as soon as mainStageRect.bottom <= headerBottomPx + 24 even while CTA is still in view', () => {
    // 390x844: headerBottom = 120, mainStage starts bottom ~565, CTA is still far below (top = 420)
    // At scrollY = 410 -> mainStage.bottom = 155 (> 144): hidden
    assert.equal(
      evaluateStickyTrigger({
        scrollY: 410,
        headerBottomPx: 120,
        ctaRect: { top: 435, bottom: 483, height: 48 },
        mainStageRect: { top: -203, bottom: 155, height: 358 },
        isCompactViewport: true,
      }),
      false
    )

    // At scrollY = 425 -> mainStage.bottom = 140 (<= 120 + 24 = 144), CTA still in view at top = 420 -> triggers!
    assert.equal(
      evaluateStickyTrigger({
        scrollY: 425,
        headerBottomPx: 120,
        ctaRect: { top: 420, bottom: 468, height: 48 },
        mainStageRect: { top: -218, bottom: 140, height: 358 },
        isCompactViewport: true,
      }),
      true
    )

    // Also triggers on mobile if mainStageRect is null/missing and CTA touches header
    assert.equal(
      evaluateStickyTrigger({
        scrollY: 600,
        headerBottomPx: 120,
        ctaRect: { top: 132, bottom: 180, height: 48 },
        mainStageRect: null,
        isCompactViewport: true,
      }),
      true
    )
  })

  it('getFallbackHeaderBottomPx returns responsive fallback heights across desktop, laptop, and mobile', () => {
    assert.equal(getFallbackHeaderBottomPx(1440), 170)
    assert.equal(getFallbackHeaderBottomPx(1280), 170)
    assert.equal(getFallbackHeaderBottomPx(1024), 138)
    assert.equal(getFallbackHeaderBottomPx(390), 120)
  })
})

describe('Item 140: formatStickyVariantSummary', () => {
  it('joins meaningful option values with middle dot and skips Default / Default Title noise', () => {
    assert.equal(
      formatStickyVariantSummary({
        Color: '14k Gold Color',
        Material: 'Brassmoissanites',
      }),
      '14k Gold Color · Brass moissanites'
    )

    assert.equal(
      formatStickyVariantSummary({
        Color: 'White Gold',
        Material: 'brasscz',
      }),
      'White Gold · Brass CZ'
    )

    assert.equal(
      formatStickyVariantSummary({
        Material: 'brassmoissanitescz',
      }),
      'Brass moissanites & CZ'
    )

    assert.equal(
      formatStickyVariantSummary({
        Material: 's925-silvermoissanitescz',
      }),
      'S925 Silver moissanites & CZ'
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

  it('resolves high-custom quote strictly without price or Add to Bag, and unavailable to Ask a Question', () => {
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
      desktopLabel: 'Ask a Question',
      mobileLabel: 'Ask a Question',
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
      'border-t border-[#e5e2dc] bg-white shadow-[0_-4px_20px_rgba(17,17,17,0.06)]',
      'data-pdp-sticky-options-trigger="true"',
      'data-pdp-sticky-options-trigger-mobile="true"',
      'data-pdp-sticky-options-popover="true"',
      'data-pdp-sticky-swatch="true"',
      'aria-expanded={optionsOpen}',
      'aria-haspopup="dialog"',
      "priceState.kind !== 'custom_quote'",
      'ContactChannelMenuPanel',
      'notifyContactMenuOpened',
      'subscribeContactMenuOpened',
      'aria-expanded={quoteMenuOpen}',
    ]
    for (const token of requiredBarTokens) {
      assert.ok(
        barSrc.includes(token),
        `ProductStickyActionBar.tsx must include ${token}`
      )
    }
    assert.equal(
      barSrc.includes('openFloatingContactWidget'),
      false,
      'ProductStickyActionBar.tsx must NOT trigger FloatingContactWidget'
    )

    // Item 141: strictly solid white surface — zero glassmorphism / backdrop-blur
    assert.equal(
      barSrc.includes('backdrop-blur'),
      false,
      'ProductStickyActionBar.tsx must NOT use backdrop-blur glassmorphism'
    )
    assert.equal(
      barSrc.includes('bg-white/95'),
      false,
      'ProductStickyActionBar.tsx must use solid bg-white (not translucent bg-white/95)'
    )

    // Every <button and <Link interactive element inside ProductStickyActionBar must wire tabIndex={tabIndex}
    const interactiveTags = barSrc.match(/<(?:button|Link)\b[\s\S]*?>/g) ?? []
    assert.ok(
      interactiveTags.length >= 10,
      `Expected interactive controls in sticky bar + popover, found ${interactiveTags.length}`
    )
    for (const tag of interactiveTags) {
      assert.ok(
        tag.includes('tabIndex={tabIndex}'),
        `Every interactive element in ProductStickyActionBar must bind tabIndex={tabIndex}: ${tag}`
      )
    }

    // Verify ProductDetailClient wires buy-box anchor, seamless trigger evaluator, mainStageRef, and cartDrawerOpen collision guard
    for (const token of [
      'id="pdp-buy-box"',
      'ref={primaryCtaRef}',
      'ref={mainStageRef}',
      'drawerOpen: cartDrawerOpen',
      'evaluateStickyTrigger',
      'shouldShowPdpStickyBar',
      'optionGroups={product.optionGroups}',
      'onSelectOption={handleOptionSelect}',
      '<ProductStickyActionBar',
    ]) {
      assert.ok(
        detailSrc.includes(token),
        `ProductDetailClient.tsx must include ${token}`
      )
    }
  })
})
