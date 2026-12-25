import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { Readable } from 'node:stream'
import { sign } from 'jsonwebtoken'
import middlewares from '../src/api/middlewares'
import { POST as adminPrepare } from '../src/api/admin/r2-media-upload/prepare/route'
import { POST as adminComplete } from '../src/api/admin/r2-media-upload/complete/route'
import { POST as storePrepare } from '../src/api/store/review-media-upload/prepare/route'
import { POST as storeComplete } from '../src/api/store/review-media-upload/complete/route'
import { POST as video } from '../src/api/store/review-video-upload/route'
import { allowsStaffRequest } from '../src/lib/staff-access'
import { directImageUpload } from '../src/lib/r2-media-upload'
import { handleR2VideoUpload } from '../src/lib/r2-video-upload'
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
      if (command.input.Range === 'bytes=0-65535') {
        const data = Buffer.alloc(file.ContentLength)
        file.header.copy(data)
        return { ...file,ContentRange:'bytes 0-'+(data.length-1)+'/'+data.length,Body:Readable.from([data]) }
      }
      const length = Math.min(file.ContentLength, command.input.Range === 'bytes=0-11' ? 12 : 32)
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
    assert.deepEqual(res.data, { key, url: 'https://img.3654u.top/' + key, content_type: mime, size_bytes: bytes, width:null,height:null })
    assert.equal(key.split('.').pop(), ext)
    if (store) assert.equal(validReviewMedia({ type: 'image', url: res.data.url }), true)
    else assert.match(key, /^test_c365\/medusa\/gold-ring-[0-9A-HJKMNP-TV-Z]{26}\.webp$/)
    assert.deepEqual(calls.map(c => c.constructor.name), ['HeadObjectCommand', 'HeadObjectCommand',
      'GetObjectCommand', 'CopyObjectCommand', 'DeleteObjectCommand', 'GetObjectCommand'])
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

test('default image routes require customer Bearer auth and keep unauthenticated responses private', async t => {
  fixture(t)
  const route = middlewares.routes?.find(r => r.matcher === '/store/review-media-upload/*')
  assert.deepEqual(route?.methods, ['POST'])
  assert.equal(route?.bodyParser, false)
  const [headers, , authenticate] = route!.middlewares as Function[]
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

const storeScope = { scope:'store_review' }
const movie = { action:'prepare', bytes:64 }

test('explicit invalid credentials never fall back to guest review or upload access', async () => {
  const jwtSecret = 'synthetic-secret'
  const scope = { resolve: () => ({ projectConfig: { http: { jwtSecret } }, debug() {} }) }
  const expired = 'Bearer ' + sign({...customer('expired'),exp:1},jwtSecret)
  for (const [path,index,body] of [['/store/feedback',0,{type:'review'}],
    ['/store/review-media-upload/*',2,storeScope],['/store/review-video-upload',0,storeScope]] as const) {
    const authenticate = middlewares.routes!.find(r => r.matcher === path)!.middlewares![index] as Function
    for (const authorization of ['', 'Bearer invalid', expired, 'Bearer ' + sign(staff,jwtSecret)]) {
      const res = response()
      const session = authorization === expired ? {auth_context:customer('cookie')} : undefined
      await authenticate({scope,body,headers:{authorization},session},res,()=>assert.fail('invalid credentials accepted'))
      assert.equal(res.code,401)
    }
  }
})

test('scoped images cannot inherit a cookie identity while scoped videos keep session auth', async () => {
  const scope = { resolve: () => ({projectConfig:{http:{jwtSecret:'synthetic-secret'}},debug(){}}) }
  const actor = customer('cookie')
  for (const [path,index] of [['/store/review-media-upload/*',2],['/store/review-video-upload',0]] as const) {
    const authenticate = middlewares.routes!.find(r => r.matcher === path)!.middlewares![index] as Function
    for (const inherited of [undefined,actor]) {
      const req = {scope,body:storeScope,headers:{},session:{auth_context:actor},auth_context:inherited}
      const res = response()
      let passed = false
      await authenticate(req,res,()=>{ passed=true })
      if (path === '/store/review-video-upload') assert.ok(passed && req.auth_context === actor)
      else if (inherited) assert.ok(!passed && res.code === 401)
      else assert.ok(passed && !req.auth_context)
    }
  }
})

test('only explicit store review uploads admit guests and scoped requests still enforce customer MFA', async t => {
  fixture(t)
  const jwtSecret = 'synthetic-secret'
  const scope = { resolve: () => ({ projectConfig: { http: { jwtSecret } }, debug() {} }) }
  for (const [path,index] of [['/store/review-media-upload/*',2],['/store/review-video-upload',0]] as const) {
    const route = middlewares.routes!.find(r => r.matcher === path)!
    const authenticate = route.middlewares![index] as Function
    for (const body of [{},{scope:'product_review'},{scope:['store_review']},{...storeScope,type:'product_review'},
      {...storeScope,product_id:'p'},storeScope]) {
      const res = response()
      const next = t.mock.fn()
      await authenticate({body,scope,headers:{}},res,next)
      assert.equal(res.code,body===storeScope ? 200 : 401)
      assert.equal(next.mock.callCount(),body===storeScope ? 1 : 0)
    }
    const res = response()
    const authorization = 'Bearer ' + sign({...customer('auth'),mfa_enabled:true},jwtSecret)
    await authenticate({body:storeScope,scope,headers:{authorization}},res,()=>assert.fail('incomplete MFA'))
    assert.equal(res.code,401)
  }
  for (const handler of [storePrepare,storeComplete,video]) {
    for (const action of ['prepare','complete']) {
      for (const scope of [undefined,'product_review','store-review','STORE_REVIEW',{},['store_review']]) {
        assert.equal((await call(handler,{scope,action},undefined)).code,401)
      }
      for (const actor of [staff,customer('')]) {
        assert.equal((await call(handler,{...storeScope,action},actor)).code,401)
      }
    }
  }
})

test('guest image and video tickets require their separate token, IP and scope before any storage access', async t => {
  fixture(t)
  const { calls,put,objects } = mockR2(t)
  const ip = '192.0.2.151'
  const otherIp = '192.0.2.152'
  for (const isVideo of [false,true]) {
    const prepare = isVideo ? video : storePrepare
    const complete = isVideo ? video : storeComplete
    const input = isVideo ? movie : request
    const actor = customer('scoped-member')
    const prepared = await call(prepare,{...input,...storeScope},undefined,ip)
    assert.equal(prepared.code,200)
    assert.equal(prepared.headers['Cache-Control'],'no-store')
    const {guest_token,receipt,upload_ticket} = prepared.data
    assert.match(guest_token,/^[\w-]{43}$/)
    const signedBody = Buffer.from((receipt ?? upload_ticket).split('.')[0],'base64url').toString()
    assert.ok(!signedBody.includes(guest_token) && !signedBody.includes(ip))
    const ticket = isVideo ? {action:'complete',receipt} : {upload_ticket}
    const payload = {...ticket,...storeScope,guest_token}
    const member = await call(prepare,{...input,...storeScope},actor,ip)
    assert.equal(member.code,200)
    assert.ok(!('guest_token' in member.data))
    const memberTicket = isVideo ? {action:'complete',receipt:member.data.receipt} : {upload_ticket:member.data.upload_ticket}
    const other = await call(prepare,{...input,...storeScope},undefined,ip)
    assert.notEqual(other.data.guest_token,guest_token)
    const denied = isVideo ? 400 : 403
    assert.equal((await call(complete,ticket,undefined,ip)).code,401)
    assert.equal((await call(complete,{...payload,scope:'product_review'},undefined,ip)).code,401)
    assert.equal((await call(complete,{...ticket,...storeScope},undefined,ip)).code,403)
    assert.equal((await call(complete,{...payload,guest_token:other.data.guest_token},undefined,ip)).code,denied)
    assert.equal((await call(complete,payload,undefined,otherIp)).code,denied)
    assert.equal((await call(complete,ticket,actor,ip)).code,denied)
    assert.equal((await call(complete,{...payload,...memberTicket},undefined,ip)).code,denied)
    assert.equal(calls.length,0)
    const url = new URL(prepared.data.upload_url ?? prepared.data.url)
    assert.equal(url.searchParams.get('X-Amz-SignedHeaders'),'content-length;content-type;host')
    const staging = url.pathname.slice(bucket.length+2)
    assert.match(staging,isVideo ? /pending-video\/review-.*\.mp4$/ : /pending-media\/store-review-.*\.webp$/)
    if (isVideo) put(staging,Buffer.from('....ftypisom'),{ContentType:'video/mp4'})
    else put(staging)
    const result = await call(complete,payload,undefined,ip)
    assert.equal(result.code,200)
    assert.equal(validReviewMedia({type:isVideo ? 'video' : 'image',url:result.data.url}),true)
    assert.ok(!('guest_token' in result.data))
    assert.deepEqual((await call(complete,payload,undefined,ip)).data,result.data)
    const copies = calls.filter(c => c instanceof CopyObjectCommand)
    assert.equal(copies.length,1)
    assert.equal(copies[0].input.CopySource,url.pathname)
    assert.equal(copies[0].input.CopySourceIfMatch,etag)
    assert.equal(copies[0].input.CacheControl,'public, max-age=31536000, immutable')
    assert.equal(objects.size,1)
    assert.equal(objects.has(staging),false)
    calls.length = 0
    objects.clear()
  }
})

test('guest tickets cannot change environment or outlive the original upload window',async t=>{
  fixture(t)
  const { calls } = mockR2(t)
  const ip = '192.0.2.156'
  const image = await call(storePrepare,{...storeScope,...request},undefined,ip)
  const mp4 = await call(video,{...storeScope,...movie},undefined,ip)
  const rejectBoth = async () => {
    const photo = await call(storeComplete,{...storeScope,guest_token:image.data.guest_token,
      upload_ticket:image.data.upload_ticket},undefined,ip)
    const clip = await call(video,{...storeScope,guest_token:mp4.data.guest_token,
      action:'complete',receipt:mp4.data.receipt},undefined,ip)
    assert.equal(photo.code,403)
    assert.equal(clip.code,400)
    assert.equal(calls.length,0)
  }
  process.env.BUSINESS_ENVIRONMENT = 'production'
  process.env.STOREFRONT_URL = 'https://www.365d4u.com'
  await rejectBoth()
  process.env.BUSINESS_ENVIRONMENT = 'test'
  delete process.env.STOREFRONT_URL
  const later = Date.now() + 901_000
  t.mock.method(Date,'now',()=>later)
  await rejectBoth()
})

test('guest uploads retain the size, MIME, magic byte and pending cleanup checks',async t=>{
  fixture(t)
  const { calls,put,objects } = mockR2(t)
  const ip = '192.0.2.153'
  for (const overrides of [{content_length:10485761},{content_type:'image/svg+xml'},{pending_key:'other'}]) {
    assert.equal((await call(storePrepare,{...storeScope,...request,...overrides},undefined,ip)).code,400)
  }
  assert.equal((await call(video,{...storeScope,...movie,bytes:10485761},undefined,ip)).code,400)
  assert.equal((await call(video,{...storeScope,...movie,content_type:'text/html'},undefined,ip)).code,400)
  const image = await call(storePrepare,{...request,...storeScope},undefined,ip)
  const mp4 = await call(video,{...movie,...storeScope},undefined,ip)
  for (const {data} of [image,mp4]) {
    const path = new URL(data.upload_url ?? data.url).pathname.slice(bucket.length+2)
    put(path,Buffer.from('not-an-image'),{ContentType:data.receipt ? 'video/mp4' : 'image/webp'})
    const ticket = data.receipt ? {action:'complete',receipt:data.receipt} : {upload_ticket:data.upload_ticket}
    const result = await call(data.receipt ? video : storeComplete,{...storeScope,...ticket,guest_token:data.guest_token},undefined,ip)
    assert.equal(result.code,400)
    assert.equal(objects.size,0)
    assert.ok(calls.at(-1) instanceof DeleteObjectCommand)
  }
  assert.ok(!calls.some(c => c instanceof CopyObjectCommand))
  delete process.env.R2_BUCKET
  const failed = await call(storePrepare,{...request,...storeScope},undefined,ip)
  assert.equal(failed.code,502)
  assert.doesNotMatch(failed.data.message,/r2|medusa|cloudflare|presigned|bff/i)
})

test('guest IP limits span images and videos but isolate prepare, complete and customer budgets',async t=>{
  fixture(t)
  const { calls } = mockR2(t)
  const ip = '192.0.2.154'
  for (let i=0;i<8;i++) {
    const result = i%2 ? await call(video,{...storeScope,...movie},undefined,ip)
      : await call(storePrepare,{...storeScope,...request},undefined,ip)
    assert.equal(result.code,200)
  }
  for (let i=0;i<12;i++) {
    const result = await call(i%2 ? video : storeComplete,{...storeScope,action:'complete'},undefined,ip)
    assert.equal(result.code,403)
  }
  for (const result of [
    await call(storePrepare,{...storeScope,...request},undefined,ip),
    await call(storeComplete,storeScope,undefined,ip),
    await call(video,{...storeScope,...movie},undefined,ip),
    await call(video,{...storeScope,action:'complete'},undefined,ip),
  ]) {
    assert.equal(result.code,429)
    assert.deepEqual(result.data,{code:'RATE_LIMITED',message:'Too many submissions. Please wait and try again.'})
    assert.ok(Number(result.headers['Retry-After'])>0 && Number(result.headers['Retry-After'])<=600)
  }
  assert.equal((await call(storePrepare,{...request,...storeScope},customer('independent'),ip)).code,200)
  assert.equal((await call(video,movie,customer('independent'),ip)).code,200)
  assert.equal((await call(storePrepare,{...request,...storeScope},undefined,'192.0.2.155')).code,200)
  assert.equal(calls.length,0)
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

test('category images and videos bind the slot, verify magic, copy the same ETag and remove staging',async t=>{
  fixture(t)
  const {put,objects,calls} = mockR2(t)
  for (const video of [false,true]) {
    const asset = video ? 'rings-banner-video-mobile' : 'rings-banner-mobile'
    const prepare = response()
    const run = async (slot:string,receipt?:string) => {
      const res = receipt ? response() : prepare
      const action = receipt ? 'complete' : 'prepare'
      if (video) await handleR2VideoUpload({action,bytes:64,receipt},
        {kind:'category',actorId:'alice',asset:slot},res as any,'catalog')
      else await directImageUpload(receipt ? {upload_ticket:receipt} : request,res as any,
        {scope:'admin-category',actor_id:'alice',asset:slot},action)
      return res
    }
    await run(asset)
    const pending = new URL(prepare.data.upload_url).pathname.slice(bucket.length+2)
    assert.match(pending,video ? /pending-video\/category-/ : /pending-media\/admin-category-/)
    const receipt = prepare.data.upload_ticket
    assert((await run(asset+'-other',receipt)).code>=400)
    if (video) put(pending,Buffer.from('....ftypisom'),{ContentType:'video/mp4'})
    else put(pending)
    const result = await run(asset,receipt)
    assert.equal(result.code,200)
    assert.match(result.data.url,new RegExp('^https://img\\.3654u\\.top/test_c365/medusa/category-assets/'+asset+
      '-[0-9A-HJKMNP-TV-Z]{26}\\.'+(video?'mp4':'webp')+'$'))
    const copy = calls.filter(c=>c instanceof CopyObjectCommand).at(-1)!
    assert.equal(copy.input.CopySourceIfMatch,etag)
    assert(!objects.has(pending))
    await run(asset)
    const bad = new URL(prepare.data.upload_url).pathname.slice(bucket.length+2)
    put(bad,Buffer.from('not an asset'),{ContentType:video?'video/mp4':'image/webp'})
    assert((await run(asset,prepare.data.upload_ticket)).code>=400)
    assert(!objects.has(bad))
  }
})

test('published image and idempotent retry return server display dimensions',async t=>{
  fixture(t)
  const {put} = mockR2(t)
  const {pending,finish} = await stage(false,'image/gif',24)
  put(pending,Buffer.from('47494638396180026801','hex'),{ContentLength:24,ContentType:'image/gif'})
  const first = await finish()
  assert.deepEqual([first.data.width,first.data.height],[640,360])
  assert.deepEqual((await finish()).data,first.data)
})
