import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { sign } from 'jsonwebtoken'
import middlewares from '../src/api/middlewares'
import { POST as adminPrepare } from '../src/api/admin/r2-media-upload/prepare/route'
import { POST as adminComplete } from '../src/api/admin/r2-media-upload/complete/route'
import { POST as storePrepare } from '../src/api/store/review-media-upload/prepare/route'
import { POST as storeComplete } from '../src/api/store/review-media-upload/complete/route'
import { POST as video } from '../src/api/store/review-video-upload/route'
import { allowsStaffRequest } from '../src/lib/staff-access'
import { validReviewMedia } from '../src/lib/media-storage'

const request = { filename: 'Gold Ring.jpeg', content_type: 'image/webp', content_length: 64 }
const webp = Buffer.from('RIFF....WEBP')
const customer = (actor_id: string) => ({ actor_type: 'customer', actor_id })
const staff = { actor_type: 'user', actor_id: 'user1' }
const bucket = 'synthetic-public'
const etag = '"original"'

function fixture(t: TestContext) {
  const old = process.env
  process.env = {
    MEDUSA_MEDIA_PROVIDER: 'r2', BUSINESS_ENVIRONMENT: 'test', COOKIE_SECRET: 'sign-test-only',
    R2_ENDPOINT: 'https://' + '0'.repeat(32) + '.r2.cloudflarestorage.com',
    R2_BUCKET: bucket, R2_ACCESS_KEY_ID: 'fixture-id', R2_SECRET_ACCESS_KEY: 'fixture-secret',
  }
  t.after(() => { process.env = old })
}

function response() {
  return {
    code: 200, data: undefined as any, headers: {} as Record<string, string>,
    setHeader(k: string, v: string) { this.headers[k] = v },
    status(n: number) { this.code = n; return this },
    json(value: unknown) { this.data = value; return this },
  }
}

async function call(handler: (req: any, res: any) => unknown, body: unknown,
  auth_context: unknown, ip = '192.0.2.1') {
  const res = response()
  await handler({ body, auth_context, headers: {}, socket: { remoteAddress: ip } }, res)
  return res
}

async function stage(store = false, content_type = request.content_type, content_length = request.content_length) {
  const actor = store ? customer('media-owner') : staff
  const prepared = await call(store ? storePrepare : adminPrepare, { ...request, content_type, content_length }, actor)
  assert.equal(prepared.code, 200)
  const url = new URL(prepared.data.upload_url)
  const pending = url.pathname.slice(bucket.length + 2)
  const ticket = { upload_ticket: prepared.data.upload_ticket as string }
  const finish = () => call(store ? storeComplete : adminComplete, ticket, actor)
  return { prepared, pending, ticket, finish, url }
}

type Stored = { ContentLength: number; ContentType: string; ETag: string; header: Buffer }
type Command = HeadObjectCommand | GetObjectCommand | CopyObjectCommand | DeleteObjectCommand

function mockR2(t: TestContext) {
  const objects = new Map<string, Stored>()
  const calls: Command[] = []
  const faults = { deleteOnce: false, conflict: false, ignoreRange: false }
  function put(key: string, header = webp, extra: Partial<Stored> = {}) {
    objects.set(key, { ContentLength: 64, ContentType: 'image/webp', ETag: etag, header, ...extra })
  }
  t.mock.method(S3Client.prototype, 'send', async (command: Command) => {
    calls.push(command)
    assert.equal(command.input.Bucket, bucket)
    const key = command.input.Key!
    if (command instanceof CopyObjectCommand) {
      if (faults.conflict) throw { $metadata: { httpStatusCode: 412 } }
      const source = command.input.CopySource!.slice(bucket.length + 2)
      objects.set(key, objects.get(source)!)
      return {}
    }
    if (command instanceof DeleteObjectCommand) {
      if (faults.deleteOnce) {
        faults.deleteOnce = false
        throw new Error('temporary delete failure')
      }
      objects.delete(key)
      return {}
    }
    const file = objects.get(key)
    if (!file) throw { $metadata: { httpStatusCode: 404 } }
    if (command instanceof HeadObjectCommand) return file
    if (command instanceof GetObjectCommand) {
      const length = Math.min(file.ContentLength, 32)
      const bytes = Buffer.alloc(length)
      file.header.copy(bytes)
      return {
        ...file,
        ContentLength: faults.ignoreRange ? file.ContentLength : length,
        ContentRange: faults.ignoreRange ? undefined : 'bytes 0-' + (length - 1) + '/' + file.ContentLength,
        Body: { transformToByteArray: async () => {
          assert.ok(!faults.ignoreRange, 'never consume an unbounded response')
          return bytes
        } },
      }
    }
    assert.fail('unexpected R2 call')
  })
  return { objects, put, calls, faults }
}

test('prepare signs only a five-minute, size-bound staged PUT and returns just Content-Type', async t => {
  fixture(t)
  const { calls } = mockR2(t)
  const { prepared, url } = await stage()
  assert.equal(prepared.data.method, 'PUT')
  assert.deepEqual(prepared.data.headers, { 'Content-Type': 'image/webp' })
  assert.equal(prepared.data.expires_in_seconds, 300)
  assert.equal(prepared.headers['Cache-Control'], 'private, no-store')
  assert.equal(url.searchParams.get('X-Amz-Expires'), '300')
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host')
  assert.doesNotMatch(url.href, /cache-control|x-amz-checksum|fixture-secret/i)
  assert.match(url.pathname, /^\/synthetic-public\/test_c365\/medusa\/pending-media\/admin-product-[a-f0-9-]{36}\.webp$/)
  assert.notEqual((await stage()).url.pathname, url.pathname)
  process.env.BUSINESS_ENVIRONMENT = 'production'
  process.env.STOREFRONT_URL = 'https://www.365d4u.com'
  const store = await stage(true, 'image/jpeg', 10485760)
  assert.match(store.pending, /^c365\/medusa\/pending-media\/store-review-[a-f0-9-]{36}\.jpg$/)
  assert.deepEqual(store.prepared.data.headers, { 'Content-Type': 'image/jpeg' })
  for (const invalid of [{ content_length: 0 }, { content_length: 10485761 }, { content_length: '100' },
    { filename: '../x' }, { content_type: 'image/svg+xml' }, { pending_key: 'x' }]) {
    assert.equal((await call(adminPrepare, { ...request, ...invalid }, staff)).code, 400)
  }
  assert.equal(calls.length, 0)
})

test('tampered, expired, wrong environment, scope and actor tickets fail before storage I/O', async t => {
  fixture(t)
  const { calls } = mockR2(t)
  const { ticket, finish } = await stage()
  const [body, mac] = ticket.upload_ticket.split('.')
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString())
  claims.pending_key = 'c365/medusa/other.png'
  const changed = Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + mac
  for (const upload_ticket of [changed, body + '.' + 'x'.repeat(43), 'invalid']) {
    assert.equal((await call(adminComplete, { upload_ticket }, staff)).code, 403)
  }
  assert.equal((await call(adminComplete, ticket, { ...staff, actor_id: 'user2' })).code, 403)
  assert.equal((await call(storeComplete, ticket, customer('user1'))).code, 403)
  assert.equal((await call(storeComplete, (await stage(true)).ticket, customer('other'))).code, 403)
  process.env.BUSINESS_ENVIRONMENT = 'production'
  process.env.STOREFRONT_URL = 'https://www.365d4u.com'
  assert.equal((await finish()).code, 403)
  process.env.BUSINESS_ENVIRONMENT = 'test'
  delete process.env.STOREFRONT_URL
  const later = Date.now() + 301_000
  t.mock.method(Date, 'now', () => later)
  assert.equal((await finish()).code, 403)
  assert.equal(calls.length, 0)
})

test('HEAD and bounded range verify all image types before conditional publish and immediate removal', async t => {
  fixture(t)
  const { objects, put, calls } = mockR2(t)
  for (const [mime, header, ext] of [
    ['image/webp', webp, 'webp'], ['image/png', Buffer.from('89504e470d0a1a0a', 'hex'), 'png'],
    ['image/jpeg', Buffer.from('ffd8ff', 'hex'), 'jpg'], ['image/gif', Buffer.from('GIF87a'), 'gif'],
    ['image/gif', Buffer.from('GIF89a'), 'gif'],
  ] as const) {
    objects.clear()
    calls.length = 0
    const store = mime !== 'image/webp'
    const bytes = mime === 'image/gif' ? 24 : 64
    const { pending, finish } = await stage(store, mime, bytes)
    put(pending, header, { ContentType: mime, ContentLength: bytes })
    const res = await finish()
    assert.equal(res.code, 200)
    const { key } = res.data
    assert.deepEqual(res.data, { key, url: 'https://img.3654u.top/' + key, content_type: mime, size_bytes: bytes })
    assert.equal(key.split('.').pop(), ext)
    if (store) assert.equal(validReviewMedia({ type: 'image', url: res.data.url }), true)
    else assert.match(key, /^test_c365\/medusa\/gold-ring-[0-9A-HJKMNP-TV-Z]{26}\.webp$/)
    assert.deepEqual(calls.map(c => c.constructor.name), ['HeadObjectCommand', 'HeadObjectCommand',
      'GetObjectCommand', 'CopyObjectCommand', 'DeleteObjectCommand'])
    assert.equal(calls[1].input.Key, pending)
    assert.deepEqual(calls[2].input, { Bucket: bucket, Key: pending, Range: 'bytes=0-31', IfMatch: etag })
    assert.deepEqual(calls[3].input, {
      Bucket: bucket, Key: key, CopySource: '/' + bucket + '/' + pending, CopySourceIfMatch: etag,
      MetadataDirective: 'REPLACE', ContentType: mime, CacheControl: 'public, max-age=31536000, immutable',
    })
    assert.deepEqual([...objects.keys()], [key])
    assert.deepEqual((await finish()).data, res.data)
    assert.equal(calls.filter(c => c instanceof CopyObjectCommand).length, 1)
  }
})

test('invalid length, MIME, magic and missing ETag are removed without copying', async t => {
  fixture(t)
  const { objects, put, calls } = mockR2(t)
  for (const extra of [
    { ContentLength: 0 }, { ContentLength: 65 }, { ContentLength: 10485761 }, { ETag: '' },
    { ContentType: 'text/html' }, { header: Buffer.from('<html>') }, { header: Buffer.from('<?php echo 1') },
    { header: Buffer.from('GIF89a') }, { header: Buffer.from('RIFF....WAVE') },
  ]) {
    const { pending, finish } = await stage()
    put(pending, webp, extra)
    const res = await finish()
    assert.equal(res.code, 400)
    assert.equal(res.data.code, 'INVALID_MEDIA_FILE')
    assert.equal(objects.size, 0)
    assert.ok(calls.at(-1) instanceof DeleteObjectCommand)
  }
  assert.equal(calls.filter(c => c instanceof GetObjectCommand).length, 4)
  assert.ok(!calls.some(c => c instanceof CopyObjectCommand))
})

test('unbounded reads, changed sources and failed cleanup cannot report a successful upload', async t => {
  fixture(t)
  const { objects, put, calls, faults } = mockR2(t)
  const { pending, finish } = await stage()
  assert.equal((await finish()).code, 409)
  put(pending)
  faults.ignoreRange = true
  assert.equal((await finish()).code, 400)
  faults.ignoreRange = false
  put(pending)
  faults.conflict = true
  assert.equal((await finish()).code, 409)
  assert.deepEqual([...objects.keys()], [pending])
  faults.conflict = false
  faults.deleteOnce = true
  assert.equal((await finish()).code, 502)
  assert.equal(objects.size, 2)
  calls.length = 0
  const res = await finish()
  assert.equal(res.code, 200)
  assert.deepEqual([...objects.keys()], [res.data.key])
  assert.ok(!calls.some(c => c instanceof CopyObjectCommand))
})

test('store image routes require customer Bearer auth and keep unauthenticated responses private', async t => {
  fixture(t)
  const route = middlewares.routes?.find(r => r.matcher === '/store/review-media-upload/*')
  assert.deepEqual(route?.methods, ['POST'])
  assert.equal(route?.bodyParser, false)
  const [headers, authenticate] = route!.middlewares as Function[]
  const jwtSecret = 'synthetic-secret'
  const actor = customer('auth')
  const scope = { resolve: () => ({ projectConfig: { http: { jwtSecret } }, debug() {} }) }
  const valid = 'Bearer ' + sign(actor, jwtSecret)
  for (const authorization of [undefined, 'Bearer invalid', 'Bearer ' + sign(staff, jwtSecret), valid]) {
    const req: any = { scope, headers: { authorization }, session: { auth_context: actor } }
    const res = response()
    await headers(req, res, () => {})
    let passed = false
    await authenticate(req, res, () => { passed = true })
    assert.equal(res.headers['Cache-Control'], 'no-store')
    assert.equal(res.headers['Referrer-Policy'], 'no-referrer')
    if (passed) assert.equal(req.auth_context.actor_id, 'auth')
    else assert.equal(res.code, 401)
    assert.equal(passed, authorization === valid)
  }
  for (const handler of [storePrepare, storeComplete]) {
    for (const actor of [undefined, staff, customer('')]) {
      assert.equal((await call(handler, request, actor)).code, 401)
    }
  }
})

test('only product staff can POST the two admin image actions', async () => {
  const grant = { enabled: true, super_admin: false, pages: ['products'], create_invoices: false, manage_payment_limit: false }
  for (const action of ['prepare', 'complete']) {
    const path = '/admin/r2-media-upload/' + action
    assert.equal(allowsStaffRequest(grant, 'POST', path), true)
    assert.equal(allowsStaffRequest({ ...grant, pages: ['orders'] }, 'POST', path), false)
    assert.equal(allowsStaffRequest({ ...grant, enabled: false }, 'POST', path), false)
    assert.equal(allowsStaffRequest(grant, 'PUT', path), false)
    assert.equal(allowsStaffRequest(grant, 'POST', path + '/other'), false)
  }
  for (const handler of [adminPrepare, adminComplete]) {
    assert.equal((await call(handler, request, undefined)).code, 401)
    assert.equal((await call(handler, request, customer('user1'))).code, 401)
  }
})

test('customer and IP daily quotas are atomic and shared with video prepare, not complete', async t => {
  fixture(t)
  process.env.REVIEW_MEDIA_CUSTOMER_DAILY_LIMIT = '1'
  process.env.REVIEW_MEDIA_IP_DAILY_LIMIT = '2'
  const actor = customer('daily')
  const ip = '192.0.2.35'
  const first = await call(storePrepare, request, actor, ip)
  assert.equal(first.code, 200)
  const blocked = await call(storePrepare, request, actor, '192.0.2.36')
  assert.equal((await call(storePrepare, request, customer('daily2'), ip)).code, 200)
  for (const res of [blocked, await call(storePrepare, request, customer('daily3'), ip),
    await call(video, { action: 'prepare', bytes: 100 }, actor, ip)]) {
    assert.equal(res.code, 429)
    assert.equal(res.data.code, 'RATE_LIMITED')
    assert.ok(Number(res.headers['Retry-After']) > 600 && Number(res.headers['Retry-After']) <= 86400)
  }
  assert.equal(blocked.headers['Cache-Control'], 'no-store')
  assert.equal(blocked.headers['Referrer-Policy'], 'no-referrer')
  const { put } = mockR2(t)
  put(new URL(first.data.upload_url).pathname.slice(bucket.length + 2))
  const result = await call(storeComplete, { upload_ticket: first.data.upload_ticket }, actor, ip)
  assert.equal(result.code, 200)
  assert.equal((await call(storePrepare, request, customer('daily3'), '192.0.2.36')).code, 200)
})

test('both image phases enforce 25 attempts per customer per ten minutes', async t => {
  fixture(t)
  const actor = customer('burst')
  for (const handler of [storePrepare, storeComplete]) {
    for (let i = 0; i < 25; i++) {
      assert.equal((await call(handler, {}, actor)).code, handler === storePrepare ? 400 : 403)
    }
    const blocked = await call(handler, {}, actor)
    assert.equal(blocked.code, 429)
    assert.equal(blocked.data.code, 'RATE_LIMITED')
    assert.ok(Number(blocked.headers['Retry-After']) > 0 && Number(blocked.headers['Retry-After']) <= 600)
  }
})

test('legacy R2 route skips raw body parsing even with relay flag set', async t => {
  fixture(t)
  process.env.ALLOW_REVIEW_MEDIA_RELAY = 'true'
  const route = middlewares.routes?.find(r => r.matcher === '/store/review-media')
  assert.equal(route?.bodyParser, false)
  const read = route!.middlewares!.at(-1) as Function
  const req = { headers: { 'content-type': 'application/octet-stream', 'content-length': '5000000' },
    on: () => assert.fail('raw reader attached') }
  const next = t.mock.fn()
  await read(req, response(), next)
  assert.equal(next.mock.callCount(), 1)
})
