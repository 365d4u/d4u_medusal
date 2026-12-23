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

function loadCheckoutFormModule(): { CheckoutReviews: React.FC; CheckoutPerks?: unknown } {
  const source = readFileSync(join(WEB_ROOT, 'src/components/checkout/CheckoutForm.tsx'), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  })
  const mod = { exports: {} as { CheckoutReviews: React.FC; CheckoutPerks?: unknown } }
  const iconStub = (props: Record<string, unknown>) => React.createElement('svg', props)
  const mocks: Record<string, unknown> = {
    react: React,
    'next/link': {
      default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) =>
        React.createElement('a', { href, ...rest }, children),
    },
    'lucide-react': {
      AlertCircle: iconStub,
      ChevronDown: iconStub,
      ShieldCheck: iconStub,
    },
    '@/lib/checkout-validation': { CA_PROVINCES: {} },
    './CheckoutLayout': { checkoutUI: { heading: '' } },
    './CheckoutValidationUI': { CheckoutFieldErrorText: () => null },
    '@/lib/us-states': { states: {} },
  }
  const req = (spec: string) => {
    if (spec in mocks) return mocks[spec]
    throw new Error(`Unexpected import ${spec} in CheckoutForm.tsx`)
  }
  new Function('require', 'module', 'exports', 'React', outputText)(req, mod, mod.exports, React)
  return mod.exports
}

describe('checkout trust strips and Trustpilot review removal', () => {
  it('renders CheckoutReviews with the 365d4u Guarantee accordion and without perks strip or Trustpilot images', () => {
    const checkoutForm = loadCheckoutFormModule()
    assert.equal(checkoutForm.CheckoutPerks, undefined)

    const html = renderToStaticMarkup(React.createElement(checkoutForm.CheckoutReviews))

    assert.match(html, /365d4u Guarantee/)
    assert.match(html, /Refund &amp; Warranty policy/)
    assert.doesNotMatch(html, /<img\b/i)
    assert.doesNotMatch(html, /Trustpilot review by/i)
    assert.doesNotMatch(html, /Trinae|Quis/i)
    assert.doesNotMatch(html, /14-day/i)
    assert.doesNotMatch(html, /Free<br\/?>shipping/i)
    assert.doesNotMatch(html, /\/brand\/checkout\/p[12]\.png/)
    assert.doesNotMatch(html, /mt-10 space-y-6/)
  })

  it('removes CheckoutPerks and Trustpilot review blocks across /checkout, /pay/[token], and /payit/[id]/[token]', () => {
    const paymentFiles = [
      'src/components/checkout/CheckoutForm.tsx',
      'src/components/checkout/CheckoutPageClient.tsx',
      'src/components/CardCheckoutClient.tsx',
      'src/components/InvoiceCheckoutClient.tsx',
      'src/components/invoice/InvoiceOrder.tsx',
    ]

    for (const rel of paymentFiles) {
      const src = readFileSync(join(WEB_ROOT, rel), 'utf8')
      assert.doesNotMatch(src, /CheckoutPerks/, `Unexpected CheckoutPerks reference in ${rel}`)
      assert.doesNotMatch(src, /Trustpilot review by/i, `Unexpected Trustpilot image in ${rel}`)
      assert.doesNotMatch(src, /\/brand\/checkout\/p[12]\.png/, `Unexpected Trustpilot asset in ${rel}`)
      assert.doesNotMatch(src, /14-day/i, `Unexpected 14-day returns strip in ${rel}`)
      assert.equal(src.includes('backdrop-blur'), false, `Forbidden backdrop-blur in ${rel}`)
      assert.equal(src.includes('backdrop-filter'), false, `Forbidden backdrop-filter in ${rel}`)
    }
  })
})
