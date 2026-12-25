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

describe('checkout trust pillars (Style B) and legacy trust strip removal', () => {
  it('renders CheckoutTrustPillars with the 3-row vector list and zero external images or Trustpilot strips', () => {
    const { CheckoutTrustPillars } = loadCheckoutTrustPillarsModule()

    const html = renderToStaticMarkup(React.createElement(CheckoutTrustPillars))

    assert.match(html, /50\+ Repurchases/)
    assert.match(html, /Long-term collectors who keep coming back/)
    assert.match(html, /1\.5-Year Warranty/)
    assert.match(html, /Backed by our 1\.5-year limited craftsmanship warranty/)
    assert.match(html, /You&#x27;re Part of Every Step/)
    assert.match(html, /Real-time design previews &amp; crafting milestones/)
    assert.doesNotMatch(html, /<img\b/i)
    assert.doesNotMatch(html, /365d4u Guarantee/i)
    assert.doesNotMatch(html, /Trustpilot review by/i)
    assert.doesNotMatch(html, /Trinae|Quis/i)
    assert.doesNotMatch(html, /14-day/i)
  })

  it('removes legacy CheckoutReviews, CheckoutPerks, and external PNG trust strips across all 3 payment surfaces', () => {
    const paymentFiles = [
      'src/components/checkout/CheckoutForm.tsx',
      'src/components/checkout/CheckoutPageClient.tsx',
      'src/components/checkout/unified/CartOrderSummary.tsx',
      'src/components/checkout/unified/CardOrderSummary.tsx',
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
    }

    for (const summaryRel of [
      'src/components/checkout/unified/CartOrderSummary.tsx',
      'src/components/checkout/unified/CardOrderSummary.tsx',
      'src/components/invoice/InvoiceOrder.tsx',
    ]) {
      const src = readFileSync(join(WEB_ROOT, summaryRel), 'utf8')
      assert.match(src, /<CheckoutTrustPillars\b/, `${summaryRel} must render unified CheckoutTrustPillars`)
    }
  })
})
