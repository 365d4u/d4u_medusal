import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchCatalogBrowse, parseShopSearchParams } from '../src/lib/catalog-api.ts'
import { handleCatalogShelfQuery } from '../src/lib/catalog-shelf-bff.ts'
import { fetchHomepageData } from '../src/lib/storefront-api.ts'
import { resolveWhatsHotViewAllHref } from '../src/lib/whats-hot.ts'

const env = {
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_shelf',
}

function mockCatalog() {
  const requests: URLSearchParams[] = []
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input))
    if (url.searchParams.get('action') === 'homepage_settings') {
      const tab = (slug: string) => ({ slug, name: slug })
      return Response.json({
        hot_tags: ['new-arrival-2026', 'lady', 'under-500', 'flash-sale', 'all'].map(tab),
        collections: ['3d-twine', 'bold-jersey', 'cursive', 'fancy-logo'].map(tab),
      })
    }
    if (url.pathname === '/store/catalog/products') requests.push(url.searchParams)
    return Response.json({ products: [], count: 0 })
  }
  return { requests, fetchImpl, env }
}

test('homepage SSR requests the first hot tag and collection newest first and keeps Fresh Drops on its feed', async () => {
  const mock = mockCatalog()
  await fetchHomepageData(mock)
  assert.deepEqual(mock.requests.map((params) => params.toString()).sort(), [
    'feed=fresh&limit=12',
    'feed=live&limit=12',
    'legacy_collection=3d-twine&sort=date&limit=12',
    'tag=new-arrival-2026&sort=date&limit=12',
  ])
})

test('catalog-shelf tab switches and View All lead to the same newest-first shop filters', async () => {
  const mock = mockCatalog()
  const home = await fetchHomepageData(mock)
  mock.requests.length = 0
  for (const [kind, tabs] of [['tag', home.hotTags], ['collection', home.collections]] as const) {
    assert.ok(tabs.length > 1)
    for (const { slug, href } of tabs) {
      const response = await handleCatalogShelfQuery(
        new Request(`https://www.365d4u.com/shop/api/catalog-shelf?kind=${kind}&key=${slug}`),
        mock
      )
      assert.equal(response.status, 200)
      const viewAll = resolveWhatsHotViewAllHref({ key: slug, moreHref: href }, '/shop', kind)
      const url = new URL(viewAll, 'https://www.365d4u.com')
      assert.equal(url.pathname, '/shop')
      await fetchCatalogBrowse(parseShopSearchParams(Object.fromEntries(url.searchParams)), mock)

      const filter = kind === 'collection' ? { legacy_collection: slug }
        : slug === 'flash-sale' ? { feed: 'flash' }
        : slug === 'all' ? {} : { tag: slug }
      const expected = { ...filter, sort: 'date' }
      assert.deepEqual(mock.requests.splice(0).map((params) => Object.fromEntries(params)), [
        { ...expected, limit: '12' },
        { ...expected, limit: '24', offset: '0' },
      ], viewAll)
    }
  }
})

test('direct shop visits without an explicit sort still use menu order', async () => {
  const mock = mockCatalog()
  for (const query of [{}, { tag: 'lady' }, { collection: 'cursive' }]) {
    const params = parseShopSearchParams(query)
    assert.equal(params.sort, 'menu_order')
    await fetchCatalogBrowse(params, mock)
    assert.equal(mock.requests.pop()?.has('sort'), false)
  }
})
