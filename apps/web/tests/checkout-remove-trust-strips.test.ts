import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const WEB_ROOT = resolve(__dirname, '..')

function loadCheckoutTrustPillarsModule(): { CheckoutTrustPillars: React.FC } {
  const source = readFileSync(
    join(WEB_ROOT, 'src/components/checkout/unified/CheckoutTrustPillars.tsx'),
    'utf8'
  )
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  })
  const mod = { exports: {} as { CheckoutTrustPillars: React.FC } }
  const req = (spec: string) => {
    if (spec === 'react') return React
    throw new Error(`Unexpected import ${spec} in CheckoutTrustPillars.tsx`)
  }
  new Function('require', 'module', 'exports', 'React', outputText)(req, mod, mod.exports, React)
  return mod.exports
}

describe('checkout trust pillars (Plan B + Icon Set 1) and legacy trust strip removal', () => {
  it('renders CheckoutTrustPillars as a 3-column horizontal monoline strip with exact titles, desktop captions, and 3 inline SVGs', () => {
    const { CheckoutTrustPillars } = loadCheckoutTrustPillarsModule()

    const html = renderToStaticMarkup(React.createElement(CheckoutTrustPillars))

    // Plan B integrated horizontal 3-column strip (no standalone beige rounded card or icon box shells)
    assert.match(html, /border-t border-\[#ece9e2\]/)
    assert.match(html, /grid-cols-3/)
    assert.match(html, /border-l border-\[#eeeae3\]/)
    assert.doesNotMatch(html, /bg-\[#faf8f5\]/i)
    assert.doesNotMatch(html, /bg-\[#faf9f7\]/i)
    assert.doesNotMatch(html, /rounded-\[12px\]/)
    assert.doesNotMatch(html, /h-\[34px\]/)

    // Exact 3-column copy + mobile-hidden desktop captions
    assert.match(html, /50\+ Repurchases/)
    assert.match(html, /Returning collectors/)
    assert.match(html, /1\.5-Year Warranty/)
    assert.match(html, /Craftsmanship cover/)
    assert.match(html, /Every Step Shared/)
    assert.match(html, /Live design previews/)
    assert.match(html, /hidden[^"]*sm:block/)

    // Exact 3 Fine Jewelry Monoline inline SVGs (stroke-width 1.25)
    const svgMatches = html.match(/<svg\b[^>]*>/g) ?? []
    assert.equal(svgMatches.length, 3, 'must render exactly 3 inline vector SVGs')
    assert.match(html, /stroke-width="1\.25"/)
    assert.match(html, /M6\.5 4\.5h11L21 9\.5 12 20 3 9\.5l3\.5-5z/)
    assert.match(html, /M12 8\.2l2\.6 3\.3L12 14\.8l-2\.6-3\.3L12 8\.2z/)
    assert.match(html, /cx="4\.5" cy="12" r="2\.2"/)
    assert.match(html, /cx="19\.5" cy="12" r="2\.2"/)

    assert.doesNotMatch(html, /<img\b/i)
    assert.doesNotMatch(html, /365d4u Guarantee/i)
    assert.doesNotMatch(html, /Trustpilot review by/i)
    assert.doesNotMatch(html, /Trinae|Quis/i)
    assert.doesNotMatch(html, /14-day/i)
  })

  it('embeds CheckoutTrustPillars inside Order summary across all 3 payment surfaces without mobile bottom split or duplicates', () => {
    const paymentFiles = [
      'src/components/checkout/CheckoutForm.tsx',
      'src/components/checkout/CheckoutPageClient.tsx',
      'src/components/checkout/InvoiceCheckoutClient.tsx',
      'src/components/checkout/unified/CartOrderSummary.tsx',
      'src/components/checkout/unified/CardOrderSummary.tsx',
      'src/components/checkout/unified/UnifiedCardSummary.tsx',
      'src/components/checkout/unified/CheckoutTrustPillars.tsx',
      'src/components/CardCheckoutClient.tsx',
      'src/components/InvoiceCheckoutClient.tsx',
      'src/components/invoice/InvoiceOrder.tsx',
    ]

    for (const rel of paymentFiles) {
      const src = readFileSync(join(WEB_ROOT, rel), 'utf8')
      assert.doesNotMatch(src, /CheckoutPerks/, `Unexpected CheckoutPerks reference in ${rel}`)
      assert.doesNotMatch(src, /CheckoutReviews/, `Unexpected legacy CheckoutReviews reference in ${rel}`)
      assert.doesNotMatch(src, /365d4u Guarantee/, `Unexpected legacy 365d4u Guarantee block in ${rel}`)
      assert.doesNotMatch(src, /img\.3654u\.top\/c365\/2025\/11\//, `Unexpected external PNG badge in ${rel}`)
      assert.doesNotMatch(src, /Trustpilot review by/i, `Unexpected Trustpilot image in ${rel}`)
      assert.doesNotMatch(src, /\/brand\/checkout\/p[12]\.png/, `Unexpected Trustpilot asset in ${rel}`)
      assert.doesNotMatch(src, /14-day/i, `Unexpected 14-day returns strip in ${rel}`)
      assert.equal(src.includes('backdrop-blur'), false, `Forbidden backdrop-blur in ${rel}`)
      assert.equal(src.includes('backdrop-filter'), false, `Forbidden backdrop-filter in ${rel}`)
      assert.doesNotMatch(src, /fixed\s+[^"']*bottom-0/, `Forbidden fixed bottom-0 in ${rel}`)
      assert.doesNotMatch(src, /order-3/, `Forbidden mobile bottom-split order-3 in ${rel}`)
    }

    // Only the 3 shared Order summary cards render CheckoutTrustPillars (exactly once each, inside the summary card)
    for (const summaryRel of [
      'src/components/checkout/unified/CartOrderSummary.tsx',
      'src/components/checkout/unified/CardOrderSummary.tsx',
      'src/components/invoice/InvoiceOrder.tsx',
    ]) {
      const src = readFileSync(join(WEB_ROOT, summaryRel), 'utf8')
      const matches = src.match(/<CheckoutTrustPillars\b/g) ?? []
      assert.equal(matches.length, 1, `${summaryRel} must render CheckoutTrustPillars exactly once`)
      assert.match(
        src,
        /<CheckoutTrustPillars\s*\/>\s*<\/div>\s*<\/aside>/,
        `${summaryRel} must embed CheckoutTrustPillars inside the Order summary card div`
      )
    }

    // Page clients must not render a second duplicate CheckoutTrustPillars
    for (const clientRel of [
      'src/components/checkout/CheckoutPageClient.tsx',
      'src/components/checkout/InvoiceCheckoutClient.tsx',
      'src/components/CardCheckoutClient.tsx',
      'src/components/InvoiceCheckoutClient.tsx',
      'src/components/checkout/unified/UnifiedCardSummary.tsx',
    ]) {
      const src = readFileSync(join(WEB_ROOT, clientRel), 'utf8')
      assert.doesNotMatch(src, /<CheckoutTrustPillars\b/, `${clientRel} must not duplicate CheckoutTrustPillars`)
    }

    // CheckoutLayout keeps the Order summary aside (with integrated trust pillars) first on mobile
    const layoutSrc = readFileSync(join(WEB_ROOT, 'src/components/checkout/CheckoutLayout.tsx'), 'utf8')
    assert.match(layoutSrc, /summaryAside:\s*'[^']*order-1 lg:order-none/)
  })
})
