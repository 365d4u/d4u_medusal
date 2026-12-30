'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { createHash } = require('node:crypto')
const { fields, mapFromBytes, nativeKey, patchString, planColumn, patchedChanges,
  stringEdits, verifyEnvironment, applyOrReverse } = require('./migrate-existing-media.cjs')
const old = 'https://img.365d4u.com/c365/2026/04/'
const r2 = 'https://img.3654u.top/c365/2026/04/'
const pair = (source, target = source, sha256 = 'a'.repeat(64)) =>
  ({ source_url: old + source, r2_url: r2 + target, sha256 })
const input = values => Buffer.from(JSON.stringify({ version: 1, mappings: values }))
const sha = value => createHash('sha256').update(value).digest('hex')

test('map accepts equivalent escaped spellings only with matching destination and SHA', () => {
  const same = pair('Aquamarine%20Pendant.jpg')
  const seen = mapFromBytes(input([same, { ...same, source_url: old + 'Aquamarine Pendant.jpg' }]))
  assert.equal(seen.exact.size, 2)
  assert.equal(seen.canonical.size, 1)
  assert.throws(() => mapFromBytes(input([same, { ...same, source_url: old + 'Aquamarine Pendant.jpg', sha256: 'b'.repeat(64) }])),
    /conflicting destinations/)
  assert.throws(() => mapFromBytes(input([same, pair('Other.jpg', 'Aquamarine%20Pendant.jpg', 'b'.repeat(64))])),
    /two content hashes/)
  for (const tail of ['file.jpg?q=1', 'file.jpg#preview', '%2e%2e/file.jpg', 'name%2fother.jpg', 'name%252F.jpg']) {
    assert.equal(nativeKey(old + tail, 'https://img.365d4u.com'), null)
    assert.throws(() => mapFromBytes(input([pair(tail)])), /unsafe URL/)
  }
})

test('HTML rewriting preserves markup, non-media values, unknown objects and transform queries', () => {
  const map = mapFromBytes(input([pair('one.jpg'), pair('two.jpg'), pair('clip.mp4')]))
  const body = '<IMG alt="' + old + 'one.jpg" src = "' + old + 'one.jpg" srcset="' +
    old + 'one.jpg 1x, ' + old + 'two.jpg 2x" data-other="x">' +
    '<video poster=\'' + old + 'one.jpg\'><source src="' + old + 'clip.mp4"></video>' +
    '<p>' + old + 'one.jpg</p><img src="' + old + 'unknown.jpg">' +
    '<img src="' + old + 'two.jpg?imageMogr2/thumbnail/50p">' +
    '<!-- <img src="' + old + 'one.jpg"> --><script>const test = \'<img src="' + old + 'two.jpg">\';</script>'
  const misses = []
  const edits = stringEdits(body, 'html', map, (label, reason, hash) => misses.push([label, reason, hash]), 'product')
  assert.equal(edits.length, 5)
  assert.deepEqual(misses, [
    ['product', 'no_verified_mapping', sha(old + 'unknown.jpg')],
    ['product', 'legacy_query_or_fragment', sha(old + 'two.jpg?imageMogr2/thumbnail/50p')],
  ])
  const result = patchString(body, edits)
  assert.ok(result.includes('alt="' + old + 'one.jpg" src = "' + r2 + 'one.jpg"'))
  assert.ok(result.includes('srcset="' + r2 + 'one.jpg 1x, ' + r2 + 'two.jpg 2x"'))
  assert.ok(result.includes('<p>' + old + 'one.jpg</p>'))
  assert.ok(result.includes('<source src="' + r2 + 'clip.mp4">'))
  assert.ok(result.includes('test = \'<img src="' + old + 'two.jpg">\''))
  assert.ok(result.includes('src="' + old + 'two.jpg?imageMogr2/thumbnail/50p"'))
  assert.equal(patchString(result, edits, true), body)
})

test('review planning selects only media leaves and can undo each selected value', () => {
  const map = mapFromBytes(input([pair('one.jpg'), pair('clip.mp4')]))
  const sample = { reviews: [
    { id: 'sample-1', content: '<img src="' + old + 'one.jpg">', product_id: 'prod_demo',
      reviewer_email: 'demo@example.invalid', media: [
        { type: 'image', url: old + 'one.jpg', note: old + 'one.jpg' },
        { type: 'video', file_url: old + 'clip.mp4' },
      ] },
  ], order_support: { image: old + 'one.jpg' } }
  const original = JSON.stringify(sample)
  const row = { id: 'doc-1', key: 'reviews', payload: original }
  const plan = planColumn('content', row, 'payload', 'content', map, () => {})
  const replacements = patchedChanges(original, plan, 'content', false)
  assert.deepEqual(replacements, [
    { keys: ['reviews', '0', 'media', '0', 'url'], value: r2 + 'one.jpg' },
    { keys: ['reviews', '0', 'media', '1', 'file_url'], value: r2 + 'clip.mp4' },
  ])
  const updated = structuredClone(sample)
  updated.reviews[0].media[0].url = r2 + 'one.jpg'
  updated.reviews[0].media[1].file_url = r2 + 'clip.mp4'
  assert.deepEqual(patchedChanges(JSON.stringify(updated), plan, 'content', true).map(row => row.value),
    [old + 'one.jpg', old + 'clip.mp4'])
  updated.reviews[0].media[1].file_url = r2 + 'changed.mp4'
  assert.throws(() => patchedChanges(JSON.stringify(updated), plan, 'content', true), /changed after planning/)
  assert.ok(!JSON.stringify(plan).includes('demo@example.invalid'))
  assert.ok(!JSON.stringify(plan).includes('order_support'))
  assert.equal(planColumn('content', { ...row, key: 'order:private' }, 'payload', 'content', map, () => {}), null)
})

test('only catalog, home, category and gallery media fields are selected', () => {
  const demo = old + 'one.jpg'
  const data = { legacy: { image: demo, website: demo, gallery_images: [{ url: demo, type: 'image' }],
    variants: [{ image: demo, label: demo }] }, unrelated: { image: demo } }
  assert.deepEqual(fields(data, 'product-meta').map(row => row.keys), [
    ['legacy', 'image'], ['legacy', 'gallery_images', '0', 'url'], ['legacy', 'variants', '0', 'image'],
  ])
  assert.deepEqual(fields({ data: { slides: [{ pc_image_url: demo, link_url: demo }] } },
    'content', 'homepage_settings').map(row => row.keys), [['data', 'slides', '0', 'pc_image_url']])
  assert.deepEqual(fields([{ image: demo, children: [{ image: demo }] }], 'content', 'category_tree_all')
    .map(row => row.keys), [['0', 'image'], ['0', 'children', '0', 'image']])
})

test('test and production compare both configured public origins', () => {
  const env = { DATABASE_URL: 'postgresql://localhost/demo', STOREFRONT_URL: 'https://testmedusa.365d4u.com',
    PUBLIC_BACKEND_URL: 'https://testmedusa.365d4u.com/' }
  assert.doesNotThrow(() => verifyEnvironment('test', env))
  const production = { ...env, STOREFRONT_URL: 'https://www.365d4u.com', PUBLIC_BACKEND_URL: 'https://www.365d4u.com/' }
  assert.doesNotThrow(() => verifyEnvironment('production', production))
  assert.throws(() => verifyEnvironment('production', { ...production, STOREFRONT_URL: env.STOREFRONT_URL }), /does not match/)
  assert.throws(() => verifyEnvironment('production', env), /does not match/)
  assert.throws(() => verifyEnvironment('test', { ...env, PUBLIC_BACKEND_URL: 'https://www.365d4u.com' }), /does not match/)
})

test('transactional JSON patch uses exact column guards and leaves business data out of assignments', async () => {
  const map = mapFromBytes(input([pair('asset.jpg')]))
  const original = '{"reviews":[{"media":[{"url":"' + old + 'asset.jpg"}], "reviewer_email":"fixture@example.invalid"}], ' +
    '"large_exact_integer":9007199254740993}'
  const forward = original.replace(old + 'asset.jpg', r2 + 'asset.jpg')
  let payload = original
  let updates = 0
  const fakeClient = {
    async query(sql, parameters) {
      assert.equal(parameters[0], 'content-1')
      if (sql.startsWith('SELECT')) {
        assert.match(sql, /FROM d4u_content_record t .* FOR UPDATE OF t$/)
        return { rows: [{ value: payload, key: 'reviews' }] }
      }
      updates++
      assert.match(sql, /SET payload=jsonb_set\(t\.payload, \$3::text\[\], to_jsonb\(\$4::text\), false\)/)
      assert.match(sql, /AND t\.payload::text=\$2 RETURNING t\.payload::text AS value$/)
      assert.equal(parameters[1], payload)
      assert.deepEqual(parameters[2], ['reviews', '0', 'media', '0', 'url'])
      assert.equal(parameters[3], updates === 1 ? r2 + 'asset.jpg' : old + 'asset.jpg')
      payload = updates === 1 ? forward : original
      return { rowCount: 1, rows: [{ value: payload }] }
    },
  }
  const entry = planColumn('content', { id: 'content-1', key: 'reviews', payload: original }, 'payload', 'content', map, () => {})
  const plan = { entries: [entry] }
  const results = await applyOrReverse(fakeClient, plan, map, false)
  assert.equal(updates, 1)
  assert.equal(results[0].after_column_sha256, sha(forward))
  payload = forward.replace('fixture@example.invalid', 'concurrent@example.invalid')
  await assert.rejects(applyOrReverse(fakeClient, plan, map, true, { results }), /changed since approval/)
  assert.equal(updates, 1)
  payload = forward
  await applyOrReverse(fakeClient, plan, map, true, { results })
  assert.equal(updates, 2)
  assert.equal(payload, original)
})
