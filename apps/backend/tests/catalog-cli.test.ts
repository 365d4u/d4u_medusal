import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Pool } from 'pg'
import { CopyObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'
import middlewares from '../src/api/middlewares'
import { catalogAccess, catalogActor } from '../src/lib/catalog-cli/auth'
import { flows } from '../src/lib/catalog-cli/variants'
import { authenticateStaffIam } from '../src/modules/staff-iam/http'
import { adminIntegrationAccess } from '../src/lib/crm-integration-auth'
import { GET as whoami } from '../src/api/admin/catalog-cli/whoami/route'
import { GET as taxonomy } from '../src/api/admin/catalog-cli/taxonomy/route'
import { POST as prepare } from '../src/api/admin/catalog-cli/media/prepare/route'
import { POST as complete } from '../src/api/admin/catalog-cli/media/complete/route'
import { POST as upsert } from '../src/api/admin/catalog-cli/products/upsert/route'
import { POST as publish } from '../src/api/admin/catalog-cli/products/publish/route'
import { GET as status } from '../src/api/admin/catalog-cli/products/status/route'

const one = 'a'.repeat(24), two = 'b'.repeat(32)
const example = (name: string) => JSON.parse(readFileSync(join(__dirname, '../../../packages/cli/examples', name, 'product.json'), 'utf8'))
const ring = example('standard-ring'), pendant = example('custom-pendant')
const routes = { whoami, taxonomy, 'media/prepare': prepare, 'media/complete': complete,
  'products/upsert': upsert, 'products/publish': publish, 'products/status': status }
function setup(t: TestContext) {
  const env = process.env
  process.env = { CATALOG_CLI_TOKENS: 'alice:' + one + ',ignored:short\nbob:' + two,
    BUSINESS_ENVIRONMENT: 'test', COOKIE_SECRET: 'fixture-cookie', MEDUSA_MEDIA_PROVIDER: 'r2',
    R2_ENDPOINT: 'https://' + '0'.repeat(32) + '.r2.cloudflarestorage.com', R2_BUCKET: 'test-direct',
    R2_ACCESS_KEY_ID: 'fixture', R2_SECRET_ACCESS_KEY: 'fixture' }
  t.after(() => { process.env = env })
}

async function call(path: keyof typeof routes, body: any = {}, scope: any = {}, token = one, header = false) {
  const req: any = { originalUrl: '/admin/catalog-cli/' + path, scope, body, query: body,
    get: (name: string) => name === (header ? 'X-D4U-Catalog-Token' : 'Authorization') ? (header ? token : 'Bearer ' + token) : undefined }
  const res = { code: 200, data: undefined as any, setHeader() {}, status(n: number) { this.code = n; return this },
    json(data: any) { this.data = data; return this } }
  let allowed = false
  catalogAccess(req, res as any, () => { allowed = true })
  if (allowed) await routes[path](req, res as any)
  assert.equal(req.auth_context, undefined)
  return res
}

test('disabled by default, short and invalid credentials denied, both headers and fallback work', async t => {
  setup(t)
  assert.equal((await call('whoami', {}, {}, 'invalid')).code, 401)
  const me = (await call('whoami')).data
  assert.equal(me.actor, 'alice')
  assert.deepEqual(me.scopes, ['catalog:read','catalog:write','catalog:publish'])
  assert.equal((await call('whoami', {}, {}, two, true)).data.actor, 'bob')
  process.env.CATALOG_CLI_TOKENS = 'malformed,sam:short'
  for (const path of Object.keys(routes) as (keyof typeof routes)[]) assert.equal((await call(path)).code, 503)
  process.env.CATALOG_CLI_TOKEN = one
  assert.equal((await call('whoami')).data.actor, 'catalog-cli')
})

test('catalog principal stays isolated and other admin routes retain both staff guards', () => {
  const config = middlewares.routes!
  const staff = config.find(r => r.middlewares?.includes(authenticateStaffIam))!
  assert.deepEqual(staff.middlewares, [authenticateStaffIam, adminIntegrationAccess])
  assert.deepEqual(config.filter(r => r.middlewares?.includes(catalogAccess)).map(r => r.matcher), ['/admin/catalog-cli/*'])
  assert.equal((staff.matcher as RegExp).test('/admin/catalog-cli/whoami'), false)
  for (const path of ['orders','customers','payment-bills','invoices','staff','staff-access','settings','products','catalog-cli-other']) {
    const originalUrl = '/admin/' + path + '/123'
    assert.match(originalUrl, staff.matcher as RegExp)
    const req: any = { originalUrl, get: () => one }
    const res: any = { setHeader() {}, status(n: number) { assert.equal(n, 403); return this }, json() {} }
    catalogAccess(req, res, () => assert.fail('catalog actor escaped scope'))
    assert.equal(catalogActor(req), undefined)
  }
})

for (const kind of ['image','video']) test(kind + ' signed 300s PUT, actor binding, magic bytes and immutable copy', async t => {
  setup(t)
  const type = kind === 'image' ? 'image/webp' : 'video/mp4'
  const data = { kind, content_type: type, filename: 'file.webp', content_length: 64 }
  const signed = (await call('media/prepare', data)).data
  assert.equal(new URL(signed.upload_url).searchParams.get('X-Amz-Expires'), '300')
  const ticket = { kind, upload_ticket: signed.upload_ticket }
  const claims = JSON.parse(Buffer.from(ticket.upload_ticket.split('.')[0], 'base64url').toString())
  if (kind === 'image') assert.equal(claims.actor_id, 'catalog-cli:alice')
  const replay = await call('media/complete', ticket, {}, two)
  assert.equal(replay.code, kind === 'image' ? 403 : 400)
  let valid = false, copies = 0
  t.mock.method(S3Client.prototype, 'send', async (cmd: any) => {
    const file = { ContentLength: 64, ContentType: type, ETag: '"etag"' }
    if (cmd instanceof HeadObjectCommand) {
      if (!cmd.input.Key?.includes('pending-')) throw { $metadata: { httpStatusCode: 404 } }
      return file
    }
    if (cmd instanceof GetObjectCommand) {
      const bytes = Buffer.alloc(kind === 'image' ? 32 : 12)
      assert.equal(cmd.input.Range, 'bytes=0-' + (bytes.length - 1))
      if (valid) bytes.write(kind === 'image' ? 'RIFF....WEBP' : '....ftypisom')
      return { ...file, ContentLength: bytes.length, ContentRange: 'bytes 0-' + (bytes.length - 1) + '/64',
        Body: { transformToByteArray: async () => bytes } }
    }
    if (cmd instanceof CopyObjectCommand) {
      assert.match(cmd.input.CacheControl!, /31536000, immutable/)
      assert.equal(cmd.input.CopySourceIfMatch, file.ETag)
      copies++
    }
    return {}
  })
  assert.equal((await call('media/complete', ticket)).code, 400)
  assert.equal(copies, 0)
  valid = true
  const result = await call('media/complete', { kind, upload_ticket: (await call('media/prepare', data)).data.upload_ticket })
  assert.equal(result.code, 200)
  assert.match(result.data.url, /^https:\/\/img\.3654u\.top\/test_c365\/medusa\//)
  assert.equal(copies, 1)
})

function catalog(t: TestContext) {
  setup(t)
  const products: any[] = [], lists: any[] = [], logs: string[] = []
  const specs = new Map(), levels = new Map(), prices = new Map()
  const channel = { id: 'sc_1', name: '365D4U Storefront' }
  const active = [channel]
  t.mock.method(Pool.prototype, 'query', async (sql: string) => {
    if (sql.includes('FROM sales_channel')) return { rows: active }
    if (sql.includes('FROM region ')) return { rows: [{ id: 'reg', currency_code: 'usd' }] }
    if (sql.includes('high_custom')) return { rows: [] }
    assert.fail('unexpected database operation')
  })
  function update(id: string, data: any) {
    const p = products.find(row => row.id === id)
    const metadata = { ...p.metadata, ...data.metadata }
    Object.assign(p, data, { metadata })
  }
  function addVariant(v: any) {
    prices.set(v.sku, v.prices[0].amount)
    return { ...v, id: 'variant_' + v.sku, price_set: { id: v.sku },
      inventory_items: [{ inventory_item_id: v.sku, required_quantity: 1 }] }
  }
  function workflow(name: keyof typeof flows, run: (input: any) => any) {
    t.mock.method(flows, name, () => ({ run: async ({ input }: any) => ({ result: run(input) }) }))
  }
  workflow('createProductsWorkflow', ({ products: [input] }) => {
    const item = { images: [], ...input, id: 'prod_' + input.handle, variants: input.variants.map(addVariant),
      options: input.options.map((o: any) => ({ ...o, id: o.title, values: o.values.map((value: string) => ({ value })) })) }
    products.push(item)
    return [item]
  })
  workflow('updateProductsWorkflow', ({ products: [input] }) => update(input.id, input))
  workflow('updateProductVariantsWorkflow', ({ product_variants }) => {
    for (const v of product_variants) Object.assign(products.flatMap(p => p.variants).find(row => row.id === v.id), v)
  })
  workflow('createProductVariantsWorkflow', ({ product_variants }) => {
    for (const v of product_variants) products.find(p => p.id === v.product_id).variants.push(addVariant(v))
  })
  for (const name of ['createInventoryLevelsWorkflow','updateInventoryLevelsWorkflow'] as const)
    workflow(name, ({ updates, inventory_levels }) => {
      for (const level of updates || inventory_levels) {
        assert.equal(level.location_id, 'loc')
        assert.equal(levels.has(level.inventory_item_id), Boolean(updates))
        levels.set(level.inventory_item_id, level)
      }
    })
  const locks = new Map<string, Promise<unknown>>()
  const services: any = {
    locking: { execute(key: string, job: () => Promise<unknown>) {
      const done = (locks.get(key) ?? Promise.resolve()).then(job, job)
      locks.set(key, done)
      return done
    } },
    query: { graph: ({ entity, filters }: any) => {
      assert.equal(entity, 'product')
      const data = structuredClone(products.filter(p => filters.handle?.includes(p.handle) || filters.id?.includes(p.id)))
      // The native graph expands the write-side option dictionary into value rows.
      for (const p of data) for (const v of p.variants)
        v.options = Object.entries(v.options).map(([option_id, value]) => ({ option_id, value }))
      return { data }
    } },
    logger: { info: (value: string) => logs.push(value) },
    product: {
      listProductCategories: () => ['rings','high-custom'].map(handle => ({ id: 'cat_' + handle, handle, name: handle, parent_category_id: 'parent' })),
      listProductTags: () => [{ id: 'gold', value: 'Gold' }],
      listProductCollections: () => [{ id: 'col', handle: 'aurora', title: 'Aurora' }],
      updateProducts: update,
    },
    customization: {
      upsertProductSpec: (spec: any) => specs.set(spec.product_id, spec),
      listProductSpecsByProductIds: () => specs,
    },
    sales_channel: { listSalesChannels: () => [channel] },
    store: { listStores: () => [{ default_location_id: 'loc' }] },
    stock_location: { retrieveStockLocation: (id: string) => ({ id, name: 'Warehouse' }) },
    fulfillment: { listShippingProfiles: () => [{ id: 'shipping' }] },
    inventory: { listInventoryLevels: () => Array.from(levels.values()) },
    pricing: {
      addPrices: (data: any[]) => data.forEach(p => prices.set(p.priceSetId, p.prices[0].amount)),
      listPriceLists: () => lists, createPriceLists: ([list]: any[]) => { lists.push({ ...list, id: 'pl' }); return lists },
      updatePriceLists: ([list]: any[]) => Object.assign(lists[0], list),
      addPriceListPrices: ([list]: any[]) => { lists[0].prices = list.prices },
      removePrices: () => { lists[0].prices = [] },
      calculatePrices: ({ id }: any) => id.map((key: string) => ({ id: key,
        calculated_amount: lists.find(l => l.status === 'active')?.prices.find((p: any) => p.price_set_id === key)?.amount ?? prices.get(key) })),
    },
  }
  const scope = { resolve: (key: string) => services[key] }
  return { scope, products, lists, levels, prices, specs, logs, active,
    push: (data: unknown) => call('products/upsert', data, scope), live: (data: unknown) => call('products/publish', data, scope) }
}

test('taxonomy includes hierarchy, store warehouse and only the active named channel', async t => {
  const { scope, active } = catalog(t)
  const { data } = await call('taxonomy', {}, scope)
  assert.equal(data.categories[0].parent_category_id, 'parent')
  assert.equal(data.tags[0].value, 'Gold')
  assert.equal(data.collections[0].handle, 'aurora')
  assert.equal(data.default_location.id, 'loc')
  assert.deepEqual(data.sales_channel, active[0])
  active.length = 0
  assert.equal((await call('taxonomy', {}, scope)).code, 400)
})

test('standard upsert preserves SKU ids, sale list, draft/live status and default-location stock', async t => {
  const { push, live, products, lists, levels, prices, logs, scope } = catalog(t)
  assert.equal((await push({ ...ring, status: 'published' })).code, 400)
  assert.equal((await push({ ...ring, categories: ['missing'] })).code, 400)
  const first = (await push(ring)).data
  assert.equal(first.action, 'created')
  assert.equal(first.status, 'draft')
  assert.equal(first.price_usd, 249)
  assert.equal(first.variant_count, 2)
  assert.equal(first.image_count, 2)
  assert.ok(first.has_cover_video && first.has_detail_video)
  const p = products[0]
  assert.equal(p.metadata.legacy.fresh_drops_weight, 12)
  assert.deepEqual(p.category_ids, ['cat_rings'])
  assert.deepEqual(p.tag_ids, ['gold'])
  assert.equal(p.collection_id, 'col')
  assert.equal(p.metadata.legacy.sale_price_list_id, 'pl')
  assert.equal(prices.get('AUR-YG-6'), 299)
  assert.equal(lists[0].prices[0].amount, 249)
  p.sales_channels.push({ id: 'unrelated' })
  const change = structuredClone(ring)
  change.variants[0].stocked_quantity = 4
  change.variants[0].sale_price_usd = 245
  const edited = (await push(change)).data
  assert.equal(edited.product_id, first.product_id)
  assert.equal(edited.action, 'updated')
  assert.equal(edited.status, 'draft')
  assert.deepEqual(p.sales_channels, [{ id: 'sc_1' }])
  assert.equal(products.length, 1)
  assert.equal(lists.length, 1)
  assert.equal(levels.get('AUR-YG-6').stocked_quantity, 4)
  assert.equal((await live({ handles: [p.handle] })).code, 400)
  assert.equal(p.status, 'draft')
  const result = (await live({ handles: [p.handle], product_ids: [p.id], confirm: true })).data
  assert.equal(result.published.length, 1)
  assert.equal(result.published[0].storefront_url, 'https://www.365d4u.com/product/' + ring.handle)
  assert.equal((await push(change)).data.status, 'published')
  assert.equal(p.metadata.cli_audit.last_published_by, 'alice')
  assert.ok(p.metadata.cli_audit.last_pushed_at)
  assert.equal((await push({ ...change, status: 'draft' })).data.status, 'draft')
  const summary = (await call('products/status', { handles: p.handle + ',absent' }, scope)).data
  assert.deepEqual(summary.missing, ['absent'])
  assert.equal(summary.products[0].price_usd, 245)
  assert.equal(summary.products[0].status, 'draft')
  assert.equal(JSON.parse(logs[0]).actor, 'alice')
  assert.ok(!logs.join('').includes(one))
})

test('concurrent retries create once, preserve consumed quota and disable exhausted sales', async t => {
  const { push, products, lists } = catalog(t)
  const results = await Promise.all([push(ring), push(ring)])
  assert.deepEqual(results.map(r => r.data.action), ['created', 'updated'])
  assert.equal(products.length, 1)
  assert.equal(lists.length, 1)
  const p = products[0]
  Object.assign(p.metadata.legacy.seckill, { total: 3, sold: 5 })
  await push(ring)
  assert.equal(p.metadata.legacy.seckill.total, 3)
  Object.assign(p.metadata.legacy.seckill, { total: 0, sold: 8, enabled: false })
  assert.equal((await push(ring)).data.price_usd, 299)
  assert.equal(lists[0].status, 'draft')
  assert.equal(p.metadata.legacy.seckill.total, 0)
})

test('quote upserts a normalized specification with no fake price or retail variant', async t => {
  const { push, live, products, specs, prices } = catalog(t)
  const created = (await push(pendant)).data
  const result = (await push({ ...pendant, deposit_cents: 15000 })).data
  assert.equal(created.product_id, result.product_id)
  assert.equal(result.mode, 'custom_quote')
  assert.equal(result.status, 'draft')
  assert.equal(result.deposit_cents, 15000)
  assert.equal(result.price_usd, null)
  assert.equal(products.length, 1)
  assert.equal(specs.size, 1)
  assert.equal(prices.size, 0)
  assert.equal(specs.get(result.product_id).self_serve_deposit_enabled, true)
  assert.equal(specs.get(result.product_id).estimated_total_max_cents, 120000)
  const item = (await live({ product_ids: [result.product_id], confirm: true })).data.published[0]
  assert.equal(item.status, 'published')
})

test('publish returns per-item failures for missing title/media/price/spec or unknown handle', async t => {
  const { push, live, products, specs, prices } = catalog(t)
  await push(ring)
  await push(pendant)
  const [p,q] = products
  const request = { handles: [p.handle, q.handle, 'absent'], confirm: true }
  p.title = ' '
  specs.clear()
  const failed = (await live(request)).data.failed
  assert.equal(failed.length, 3)
  assert.match(JSON.stringify(failed), /specification/)
  assert.match(JSON.stringify(failed), /title/)
  p.title = 'Ring'
  p.images = []
  p.thumbnail = null
  assert.match(JSON.stringify((await live(request)).data.failed), /image/)
  p.thumbnail = ring.images[0]
  prices.clear()
  p.variants = []
  assert.match(JSON.stringify((await live(request)).data.failed), /USD/)
  assert.ok(products.every(product => product.status === 'draft'))
})
