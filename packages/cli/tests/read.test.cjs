const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'd4u-read-'))
  const token = 'test-bearer-private'
  const requests = []
  const state = { code: 200 }
  const server = createServer((req, res) => {
    assert.equal(req.method, 'GET')
    assert.equal(req.headers.authorization, 'Bearer ' + token)
    assert.equal(req.headers.cookie, undefined)
    const { pathname, searchParams } = new URL(req.url, 'http://localhost')
    const query = Object.fromEntries(searchParams)
    requests.push({ pathname, query })
    const media = [{ type: 'video', url: 'https://example.org/a.mp4?signature=hidden-secret' },
      { type: 'image', url: 'https://example.org/a.jpg' }]
    const product = { id: 'prod_1', handle: 'ring', title: 'Ring', status: 'draft', categories: ['rings'],
      variants: [{ sku: 'a', price_usd: 10 }], deposit_cents: 200, images: media.slice(1), videos: media.slice(0, 1) }
    const item = { record_id: 'cli:d1', product_code: 'AB', completed_at: '2026-01-01', status: 'published', media }
    const review = { id: 'r1', status: 'pending', content: 'Great! ' + token, rating: 5, pinned: true, media }
    const payloads = {
      'products/status': { product }, 'products/list': { products: [product] },
      taxonomy: { categories: [
        { id: 'c1', name: 'Jewelry', handle: 'jewelry', parent_category_id: null },
        { id: 'c2', name: 'Rings', handle: 'rings', parent_category_id: 'c1' },
        { id: 'c3', name: 'Silver', handle: 'silver', parent_category_id: 'c2' },
      ] },
      'reviews/status': { reviews: query.ids === 'missing' ? [] : [review] }, 'reviews/list': { reviews: [review] },
      'daily/status': { items: [item] }, 'daily/list': { items: [item] },
    }
    if (pathname.endsWith('/taxonomy')) assert.equal(req.headers['x-d4u-cli-command'], 'category list')
    if (pathname.includes('/categories/')) {
      assert.equal(req.headers['x-d4u-cli-command'], 'category get')
      const [parent,category,child] = payloads.taxonomy.categories
      if (pathname.includes('/absent/')) { res.writeHead(404); return res.end('{}') }
      payloads[pathname.split('/catalog-cli/')[1]] = { parent,category,children:[child],live_version:2,active_drafts:[{revision:3}] }
    }
    const payload = payloads[pathname.replace(/^\/admin\/catalog-cli\//, '')]
    assert.ok(payload)
    res.writeHead(state.code, { 'Set-Cookie': 'sid=hidden-secret' })
    res.end(JSON.stringify({ ...payload, count: 32, rating: state.legacy ? undefined : Number(query.rating), limit: Number(query.limit), offset: Number(query.offset || 0),
      access_token: token, nested: { cookie: 'sid=hidden-secret', apiKey: 'hidden-secret', secret: 'hidden-secret' },
      message: state.code === 200 ? 'Bearer hidden-secret' : 'hidden-secret ' + token }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); rmSync(home, { recursive: true, force: true }) })
  async function run(args, code = 0, json = true) {
    const env = { ...process.env, HOME: home, USERPROFILE: home, D4U_TOKEN: token,
      D4U_API_URL: 'http://127.0.0.1:' + server.address().port }
    const result = await promisify(execFile)(process.execPath,
      [join(__dirname, '../dist/bin.js'), ...args, ...(json ? ['--json'] : [])], { env }).catch(error => error)
    assert.doesNotMatch(result.stdout + result.stderr, /test-bearer-private|hidden-secret|access_token|apiKey|cookie/i)
    assert.equal(result.code ?? 0, code, result.stdout + result.stderr)
    if (!json) return result.stdout + result.stderr
    assert.equal(result.stderr, '')
    return JSON.parse(result.stdout)
  }
  return { run, requests, state }
}

test('product and catalog use exact encoded lookup, filters, default and explicit pagination', async t => {
  const { run, requests } = await fixture(t)
  const page = await run(['product','list','--search','A & B','--status','draft','--category','rings','--limit','100','--offset','2'])
  assert.equal(page.products[0].id, 'prod_1')
  assert.deepEqual(requests[0], { pathname: '/admin/catalog-cli/products/list',
    query: { q: 'A & B', status: 'draft', category: 'rings', limit: '100', offset: '2' } })
  assert.match(await run(['catalog','list','--q','ring','--management'], 0, false), /Ring[\s\S]*32.*--offset 20/)
  assert.deepEqual(requests[1].query, { q: 'ring', limit: '20' })
  await run(['catalog','list','--search','silver','--category','rings','--status','draft'])
  assert.deepEqual(requests.at(-1),{ pathname:'/admin/catalog-cli/products/list',
    query:{ q:'silver',category:'rings',status:'draft',limit:'20' } })
  for (const [command, lookup] of [['product','prod_1'], ['catalog','prod_1'], ['catalog','ring']]) {
    const { product } = await run([command,'get',lookup,...(lookup === 'ring' ? ['--management'] : [])])
    assert.deepEqual(requests.at(-1).query, { lookup })
    assert.equal(product.variants[0].price_usd, 10)
    assert.equal(product.deposit_cents, 200)
    assert.equal(product.videos[0].url, 'https://example.org/a.mp4')
  }
})

test('category resolves both parent and child by ID or handle, then filters and pages the tree', async t => {
  const { run, requests } = await fixture(t)
  for (const lookup of ['rings','c2']) {
    const { category } = await run(['category','get',lookup])
    assert.equal(category.live_version, 2)
    assert.equal(category.active_drafts[0].revision, 3)
    assert.equal(category.parent.id, 'c1')
    assert.equal(category.children[0].id, 'c3')
  }
  const page = await run(['category','list','--tree','--parent','jewelry','--limit','1','--offset','1'])
  assert.equal(page.count, 2)
  assert.equal(page.categories[0].depth, 1)
  assert.equal((await run(['category','list','--parent','c1','--q','RING'])).count, 1)
  assert.match((await run(['category','get','absent'], 1)).error, /404/)
  assert.deepEqual(requests.map(r => r.pathname.split('/catalog-cli/')[1]), ['categories/rings/page','categories/c2/page','taxonomy','taxonomy','categories/absent/page'])
})

test('daily and all Customer Say aliases preserve list keys and request full media details', async t => {
  const { run, requests } = await fixture(t)
  assert.equal((await run(['daily','list','--q','AB','--status','published'])).items[0].product_code, 'AB')
  assert.deepEqual(requests.at(-1).query, { q: 'AB', status: 'published', limit: '20' })
  assert.equal((await run(['daily','get','cli:d1'])).item.media.length, 2)
  assert.deepEqual(requests.at(-1).query, { ids: 'cli:d1', detail: '1' })
  for (const name of ['reviews','review','customer-say']) {
    const page = await run([name,'list','--rating','5','--status','pending','--offset','5','--limit','10','--q','Great'])
    assert.equal(page.reviews[0].rating, 5)
    assert.deepEqual(requests.at(-1).query, { q: 'Great', status: 'pending', rating: '5', limit: '10', offset: '5' })
    const { review } = await run([name,'get','r1'])
    assert.match(review.content, /Great!/)
    assert.equal(review.pinned, true)
    assert.equal(review.media.length, 2)
    assert.deepEqual(requests.at(-1).query, { ids: 'r1', detail: '1' })
  }
  assert.match(await run(['customer-say','get','r1'], 0, false), /Great!/)
  assert.match((await run(['review','get','missing'], 1)).error, /404/)
})

test('invalid input and write aliases fail locally, HTTP errors give safe actions', async t => {
  const { run, requests, state } = await fixture(t)
  for (const args of ['daily list --limit 0','category list --limit 101','product list --offset 1.5',
    'review list --rating 6','customer-say list --status draft','product list --q a --search b',
    'review approve id --yes','customer-say push path','daily get','product get a b','category get x --tree'])
    assert.ok((await run(args.split(' '), 1)).error)
  assert.equal(requests.length, 0)
  state.legacy = true
  assert.match((await run(['review','list','--rating','5'], 1)).error, /星级筛选/)
  for (const [code, hint] of [[401,/d4u login/], [403,/管理员.*reviews/], [404,/检查 ID/], [500,/查询失败/]]) {
    state.code = code
    assert.match((await run(['review','get','r1'], 1)).error, hint)
    assert.match(await run(['product','list'], 1, false), new RegExp('HTTP ' + code))
  }
})
