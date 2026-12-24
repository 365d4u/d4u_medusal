import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { fetchGlobalPoliciesDetailed, parseGlobalPoliciesPayload } from '../src/lib/catalog-api.ts'

const snapshot = JSON.parse(readFileSync(new URL('../../backend/scripts/woo-global-policies.json', import.meta.url), 'utf8'))
const require = createRequire(import.meta.url)

// Node's TS loader cannot execute JSX. Render both real TSX components with React SSR.
function load(name: string, imports: Record<string, unknown> = {}) {
  const source = readFileSync(new URL('../src/components/' + name + '.tsx', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } })
  const exports: Record<string, React.ComponentType<any>> = {}
  new Function('require', 'exports', outputText)((key: string) => imports[key] ?? require(key), exports)
  return exports
}
const { ProductPoliciesAccordion } = load('pdp/ProductPoliciesAccordion', {
  '@/components/storefront/StructuredBlocksView': load('storefront/StructuredBlocksView'),
})
const product = {
  descriptionBlocks: [{ type: 'paragraph', text: 'Piece description' }],
  specificationBlocks: [{ type: 'paragraph', text: 'Piece specs' }],
}
const plain = (s: string) => s.replace(/<[^>]+>/g, '').replaceAll('&amp;', '&').replaceAll('&#x27;', "'").replace(/\s/g, '')

test('only standard PDP mounts the policy accordion and preserves the original cache', async () => {
  const page = readFileSync(new URL('../src/app/product/[handle]/page.tsx', import.meta.url), 'utf8')
  assert.equal(page.match(/<ProductPoliciesSection\s+product=\{product\}\s+policiesPromise=\{policiesPromise\}/g)?.length, 1)
  assert.doesNotMatch(page, /<CustomProductDetailClient[\s\S]*?<ProductPoliciesSection[\s\S]*?<\/CustomProductDetailClient>/)
  const result = await fetchGlobalPoliciesDetailed({
    env: { MEDUSA_PUBLISHABLE_KEY: 'pk_local', MEDUSA_BACKEND_URL: 'http://localhost' },
    fetchImpl: async (url, init) => {
      assert.equal(String(url), 'http://localhost/store/legacy?action=global_policies')
      assert.equal((init as { next?: { revalidate?: number } })?.next?.revalidate, 300)
      return Response.json(snapshot)
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.policies.faqs.length, 14)
})

for (const [suffix, flags] of [
  ['', {}], ['', { isReadyToShip: true }],
  ['_for_flash_sale', { isFlashSale: true }], ['_for_semi_deposit', { isSemiCustom: true }],
] as const) {
  test('standard accordion retains Woo copy for ' + JSON.stringify(flags), () => {
    const html = renderToStaticMarkup(createElement(ProductPoliciesAccordion, {
      product: { ...product, ...flags }, policies: parseGlobalPoliciesPayload(snapshot),
    }))
    assert.deepEqual([...html.matchAll(/<summary[^>]*><span>(.*?)<\/span>/g)].map(m => m[1]), [
      'Description &amp; Details', 'Specifications', 'Process Details', 'Shipping Policy', 'Refund &amp; Returns', 'FAQs',
    ])
    assert.doesNotMatch(html, /backdrop-blur|�|data-lark|<script|&amp;amp;/)
    const body = plain(html)
    for (const field of ['Piece specs', 'Piece description', snapshot['process_details' + suffix],
      snapshot.refund_returns, snapshot.shipping_policy, snapshot.faqs.description,
      ...snapshot.faqs.items.flatMap((item: any) => [item.question, item.answer])]) {
      assert.ok(body.includes(plain(field)), field.slice(0, 65))
    }
  })
}

test('specifications and four policies use identical native summaries without a description', () => {
  const html = renderToStaticMarkup(createElement(ProductPoliciesAccordion, {
    product: { ...product, descriptionBlocks: [] }, policies: parseGlobalPoliciesPayload(snapshot),
  }))
  const summaries = html.match(/<summary[^>]*>/g) ?? []
  assert.equal(summaries.length, 5)
  assert.equal(new Set(summaries).size, 1)
  assert.match(html, /<details[^>]*open=""[^>]*><summary[^>]*><span>Specifications/)
})

test('legacy markup cannot create active links, scripts or event handlers', () => {
  const policies = parseGlobalPoliciesPayload({
    shipping_policy: '<script>alert(1)</script><p onclick="evil()"><a href="javascript:evil()">Safe</a></p>',
  })
  const html = renderToStaticMarkup(createElement(ProductPoliciesAccordion, { product, policies }))
  assert.match(html, /Safe/)
  assert.doesNotMatch(html, /alert|evil|onclick|javascript|href=/)
})
