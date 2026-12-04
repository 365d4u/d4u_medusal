import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import express from 'express'
import { mountReviewMedia } from '../src/review-media.mjs'

const get = fetch
const known = '11111111-1111-4111-8111-111111111111.png'
const unknown = '22222222-2222-4222-8222-222222222222.png'
const testCosBase = 'https://img.365d4u.com/c365/medusa/test/'
const exactTarget = testCosBase + 'legacy-reviews/' + known

async function server(t, options) {
  const app = express()
  mountReviewMedia(app, {
    backend: 'http://synthetic-backend.invalid',
    publishableKey: 'fixture-test-key',
    legacyMediaBase: testCosBase,
    ...options,
  })
  const listener = app.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  t.after(() => new Promise(resolve => listener.close(resolve)))
  return 'http://127.0.0.1:' + listener.address().port
}

test('Legacy review redirect stays on the confirmed COS object and rejects another deployment', async t => {
  const test = await server(t, { legacyMediaFiles: known, environment: 'test' })
  const production = await server(t, { legacyMediaFiles: known, environment: 'production' })
  const checked = await get(test + '/review-media/' + known, { redirect: 'manual' })
  assert.equal(checked.status, 302)
  assert.equal(checked.headers.get('location'), exactTarget)
  assert.equal((await get(test + '/review-media/' + unknown, { redirect: 'manual' })).status, 404)
  assert.equal((await get(production + '/review-media/' + known, { redirect: 'manual' })).status, 404)
})

test('Storefront forwards review bytes and verifies unlisted historical aliases before redirecting', async t => {
  const view = await server(t, { environment: 'test' })
  const attempted = []
  const newUpload = { url: 'https://img.3654u.top/test_c365/medusa/review.png', type: 'image' }
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    attempted.push({ url, method: request.method })
    if (url === 'http://synthetic-backend.invalid/store/review-media') {
      assert.equal(request.headers['x-publishable-api-key'], 'fixture-test-key')
      assert.deepEqual(request.body, Buffer.from([0, 1, 2, 3]))
      return Response.json(newUpload)
    }
    return url === exactTarget
      ? new Response(null, { headers: { 'content-type': 'image/png' } })
      : new Response(null, { status: 404 })
  })
  const uploaded = await get(view + '/api/review-media', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.from([0, 1, 2, 3]),
  })
  assert.equal(uploaded.status, 200)
  assert.deepEqual(await uploaded.json(), newUpload)
  assert.equal((await get(view + '/review-media/' + known, { redirect: 'manual' })).status, 302)
  assert.equal((await get(view + '/review-media/' + unknown, { redirect: 'manual' })).status, 404)
  assert.deepEqual(attempted.map(r => r.method), ['POST', 'HEAD', 'HEAD'])
})

test('An R2 legacy redirect requires an exact verified file and environment', async t => {
  const testR2Base = 'https://img.3654u.top/test_c365/medusa/'
  const ready = await server(t, { legacyMediaBase: testR2Base, legacyMediaFiles: known, environment: 'test' })
  const unspecified = await server(t, { legacyMediaBase: testR2Base, environment: 'test' })
  const production = await server(t, { legacyMediaBase: testR2Base, legacyMediaFiles: known, environment: 'production' })
  const confirmed = await get(ready + '/review-media/' + known, { redirect: 'manual' })
  assert.equal(confirmed.status, 302)
  assert.equal(confirmed.headers.get('location'), testR2Base + 'legacy-reviews/' + known)
  for (const url of [ready + '/review-media/' + unknown, unspecified + '/review-media/' + known,
    production + '/review-media/' + known]) {
    assert.equal((await get(url, { redirect: 'manual' })).status, 404)
  }
})
