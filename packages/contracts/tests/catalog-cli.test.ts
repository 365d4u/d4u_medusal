import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compareSemver, CATALOG_CLI_DEFAULT_MIN_VERSION, CATALOG_CLI_VERSION_HEADER,
  validateCatalogCliProductManifest as validate, validateCatalogCliUpsertPayload as upsert,
  validateCatalogCliPublishPayload as publish } from '../src'

const example = (dir: string) => JSON.parse(readFileSync(join(__dirname, '../../cli/examples', dir, 'product.json'), 'utf8'))
const ring = example('standard-ring')
const pendant = example('custom-pendant')

test('catalog version floor accepts stable releases and compares components numerically', () => {
  assert.equal(CATALOG_CLI_DEFAULT_MIN_VERSION, '0.10.0')
  assert.equal(CATALOG_CLI_VERSION_HEADER, 'x-d4u-cli-version')
  for (const value of [null, undefined, '', 'v0.3.0', '0.03.0', '0.3', '1.0.0-rc.1', '1.0.0+dev', ' 3.0.0', '0.2.99'])
    assert.equal(compareSemver(value, CATALOG_CLI_DEFAULT_MIN_VERSION), -1)
  assert.equal(compareSemver('0.3.0', '0.3.0'), 0)
  assert.equal(compareSemver('0.10.0', '0.9.99'), 1)
  assert.equal(compareSemver('1.2.9', '1.2.10'), -1)
  assert.equal(compareSemver('2.0.0', '1.99.99'), 1)
})

test('standard and quote examples work, draft is the only writable status', () => {
  assert.deepEqual(upsert(ring), ring)
  assert.deepEqual(validate(pendant), pendant)
  assert.equal(upsert({ ...pendant, status: 'draft' }).status, 'draft')
  assert.throws(() => upsert({ ...ring, status: 'published' }), /publish/)
  assert.throws(() => validate({ ...ring, sales_channels: [] }), /sales_channels/)
  assert.throws(() => validate({ ...ring, metadata: {} }), /metadata/)
  assert.throws(() => validate({ ...ring, handle: 'ring_bad' }), /handle/)
  assert.throws(() => validate({ ...ring, fresh_drops_weight: -1 }), /fresh_drops/)
})

test('checks USD, stock, option combinations and SKU uniqueness', () => {
  const [a,b] = ring.variants
  for (const change of [{ price_usd: -1 }, { sale_price_usd: 400 }, { price_usd: 29.999 },
    { stocked_quantity: -2 }, { sku: b.sku }, { options: b.options }, { options: { Size: '8' } }])
    assert.throws(() => validate({ ...ring, variants: [{ ...a, ...change }, b] }))
  assert.throws(() => validate({ ...ring, variants: [] }))
})

test('custom pricing uses integer cents, range and deposit rules and no retail variant', () => {
  for (const change of [{ variants: ring.variants }, { deposit_cents: 0.01 }, { deposit_cents: null },
    { deposit_cents: 90000 }, { estimated_total_max_cents: 50000 }])
    assert.throws(() => validate({ ...pendant, ...change }))
  assert.equal(upsert({ title: 'Quote only', mode: 'custom_quote', handle: 'quote-only' }).mode, 'custom_quote')
})

test('local paths allowed only in manifest, normalized media URLs must differ', () => {
  const local = { ...ring, images: ['ring.jpg'], video: 'media/ring.mp4' }
  assert.doesNotThrow(() => validate(local))
  assert.throws(() => upsert(local))
  for (const video of ['../outside.mp4','http://host/a.mp4','https://fake.test/a.mp4',
    ring.catalog_cover_video.replace('ring-cover', '%72ing-cover')])
    assert.throws(() => validate({ ...ring, video }))
  assert.throws(() => upsert({ ...ring, images: ['javascript:void(0)'] }))
})

test('publication requires explicit confirmation and concrete targets', () => {
  for (const payload of [{}, { confirm: true }, { confirm: 'true', handles: ['ring'] }, { confirm: true, handles: ['*'] }])
    assert.throws(() => publish(payload))
  assert.deepEqual(publish({ confirm: true, product_ids: ['prod_one'] }).product_ids, ['prod_one'])
})

test('catalog accepts nullable, paired display sizes only and retains legacy video aliases',()=>{
  const payload = {...ring,cover_video_width:1,cover_video_height:8192,video_width:null,video_height:null,
    detail_video_width:540,detail_video_height:960,image_width:300,image_height:200,
    gallery_images:[{url:ring.images[0],width:300,height:200}]}
  assert.deepEqual(upsert(payload),payload)
  for (const width of ['10',0,-1,8193,null,0.5,NaN]) {
    assert.throws(()=>upsert({...payload,image_width:width}))
    assert.throws(()=>upsert({...payload,gallery_images:[{url:ring.images[0],width,height:100}]}))
  }
})
