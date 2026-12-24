import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'
import type { MedusaResponse } from '@medusajs/framework/http'
import { handleR2VideoUpload } from '../src/lib/r2-video-upload'
import { validReviewMedia } from '../src/lib/media-storage'

const review = { kind: 'review', actorId: 'customer-one' } as const
const admin = { kind: 'admin', actorId: 'admin-one' } as const

async function call(body: unknown, owner: Parameters<typeof handleR2VideoUpload>[1] = review) {
  const result = { status: 200, data: {} as Record<string, string> }
  const response = {
    setHeader() {},
    status(code: number) { result.status = code; return this },
    json(data: Record<string, string>) { result.data = data },
  }
  await handleR2VideoUpload(body, owner, response as unknown as MedusaResponse)
  return result
}

test('publishes a size-bound browser R2 upload once and returns the same rotated dimensions on retry', async t => {
  const oldEnv = process.env
  process.env = {
    BUSINESS_ENVIRONMENT: 'test', STOREFRONT_URL: 'https://testmedusa.365d4u.com',
    R2_ENDPOINT: 'https://' + '0'.repeat(32) + '.r2.cloudflarestorage.com',
    R2_BUCKET: 'synthetic-bucket', R2_ACCESS_KEY_ID: 'synthetic',
    R2_SECRET_ACCESS_KEY: 'synthetic', COOKIE_SECRET: 'synthetic-receipt-key',
  }
  t.after(() => { process.env = oldEnv })

  assert.equal((await call({ action: 'prepare', bytes: 10 * 1024 ** 2 + 1 })).status, 400)
  const prepared = await call({ action: 'prepare', bytes: 1000 })
  assert.equal(prepared.status, 200)
  const upload = new URL(prepared.data.url)
  assert.equal(upload.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host')
  assert.match(upload.pathname, /^\/synthetic-bucket\/test_c365\/medusa\/pending-video\/review-.*\.mp4$/)
  assert.equal((await call({ action: 'complete', receipt: prepared.data.receipt }, admin)).status, 400)
  assert.equal((await call({ action: 'complete', receipt: prepared.data.receipt }, {
    kind: 'review', actorId: 'customer-two',
  })).status, 400)
  const adminUpload = await call({ action: 'prepare', bytes: 1000 }, admin)
  assert.equal((await call({ action: 'complete', receipt: adminUpload.data.receipt }, {
    kind: 'admin', actorId: 'admin-two',
  })).status, 400)

  let published = false
  let copiedKey: string | undefined
  const commands = t.mock.method(S3Client.prototype, 'send', async command => {
    if (command instanceof HeadObjectCommand) {
      if (published) return { ContentLength: 1000, ContentType: 'video/mp4' }
      throw { $metadata: { httpStatusCode: 404 } }
    }
    if (command instanceof GetObjectCommand) {
      if (command.input.Key === copiedKey) {
        const data = Buffer.alloc(1000)
        function box(p:number,size:number,kind:string) {data.writeUInt32BE(size,p);data.write(kind,p+4)}
        box(0,12,'ftyp');box(12,136,'moov');box(20,128,'trak');box(28,92,'tkhd')
        data.writeInt32BE(65536,80);data.writeInt32BE(-65536,88)
        data.writeUInt32BE(640*65536,112);data.writeUInt32BE(360*65536,116)
        box(120,28,'mdia');box(128,20,'hdlr');data.write('vide',144)
        return {ContentLength:1000,ContentRange:'bytes 0-999/1000',Body:Readable.from([data])}
      }
      assert.equal(command.input.Range, 'bytes=0-11')
      assert.equal(command.input.Key, upload.pathname.slice('/synthetic-bucket/'.length))
      return {
        ContentLength: 12, ContentRange: 'bytes 0-11/1000', ContentType: 'video/mp4', ETag: '"uploaded"',
        Body: { transformToByteArray: async () => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom')]) },
      }
    }
    if (command instanceof CopyObjectCommand) {
      assert.equal(command.input.CopySource, upload.pathname)
      assert.equal(command.input.CopySourceIfMatch, '"uploaded"')
      assert.equal(command.input.MetadataDirective, 'REPLACE')
      assert.equal(command.input.ContentType, 'video/mp4')
      assert.equal(command.input.CacheControl, 'public, max-age=31536000, immutable')
      copiedKey = command.input.Key
      published = true
      return {}
    }
    if (command instanceof DeleteObjectCommand) {
      assert.equal('/synthetic-bucket/' + command.input.Key, upload.pathname)
      return {}
    }
    assert.fail('Unexpected S3 request')
  })
  const first = await call({ action: 'complete', receipt: prepared.data.receipt })
  assert.equal(first.status, 200)
  assert.ok(commands.mock.calls.at(-2)?.arguments[0] instanceof DeleteObjectCommand)
  assert.deepEqual(first.data, { url: 'https://img.3654u.top/' + copiedKey, type: 'video', width:360,height:640 })
  assert.equal(validReviewMedia(first.data), true)
  assert.deepEqual(await call({ action: 'complete', receipt: prepared.data.receipt }), first)
  assert.equal(commands.mock.calls.filter(({ arguments: [command] }) => command instanceof CopyObjectCommand).length, 1)
})

test('product videos use the same immutable publication and clean up their staging key', async t => {
  const old = process.env
  process.env = {
    BUSINESS_ENVIRONMENT: 'test', R2_ENDPOINT: 'https://' + '0'.repeat(32) + '.r2.cloudflarestorage.com',
    R2_BUCKET: 'synthetic-bucket', R2_ACCESS_KEY_ID: 'fixture', R2_SECRET_ACCESS_KEY: 'fixture', COOKIE_SECRET: 'fixture',
  }
  t.after(() => { process.env = old })
  const prepared = await call({ action: 'prepare', bytes: 200 }, admin)
  const path = new URL(prepared.data.url).pathname
  const commands = t.mock.method(S3Client.prototype, 'send', async command => {
    if (command instanceof HeadObjectCommand) throw { $metadata: { httpStatusCode: 404 } }
    if (command instanceof GetObjectCommand) return {
      ContentLength: 12, ContentRange: 'bytes 0-11/200', ContentType: 'video/mp4', ETag: '"mp4"',
      Body: { transformToByteArray: async () => Buffer.from('....ftypisom') },
    }
    if (command instanceof CopyObjectCommand) {
      assert.equal(command.input.CopySource, path)
      assert.equal(command.input.CopySourceIfMatch, '"mp4"')
      assert.equal(command.input.ContentType, 'video/mp4')
      assert.equal(command.input.MetadataDirective, 'REPLACE')
      assert.equal(command.input.CacheControl, 'public, max-age=31536000, immutable')
      return {}
    }
    if (command instanceof DeleteObjectCommand) {
      assert.equal('/synthetic-bucket/' + command.input.Key, path)
      return {}
    }
    assert.fail('Unexpected S3 request')
  })
  const done = await call({ action: 'complete', receipt: prepared.data.receipt }, admin)
  assert.equal(done.status, 200)
  assert.match(done.data.url, /^https:\/\/img\.3654u\.top\/test_c365\/medusa\/video-.*\.mp4$/)
  assert.deepEqual(commands.mock.calls.map(c => c.arguments[0].constructor.name),
    ['HeadObjectCommand', 'GetObjectCommand', 'CopyObjectCommand', 'DeleteObjectCommand', 'GetObjectCommand'])
})

test('product upload failures explain the next step without exposing the storage provider', async t => {
  const oldEnv = process.env
  process.env = {
    BUSINESS_ENVIRONMENT: 'test', R2_ENDPOINT: 'https://' + '0'.repeat(32) + '.r2.cloudflarestorage.com',
    R2_BUCKET: 'synthetic-bucket', R2_ACCESS_KEY_ID: 'synthetic',
    R2_SECRET_ACCESS_KEY: 'synthetic', COOKIE_SECRET: 'synthetic-receipt-key',
  }
  t.after(() => { process.env = oldEnv })
  const prepare = {action:'prepare', bytes:1000}
  const {data:{receipt}} = await call(prepare,admin)
  t.mock.method(S3Client.prototype,'send',async () => { throw {$metadata:{httpStatusCode:404}} })
  const missing = await call({action:'complete',receipt},admin)
  delete process.env.R2_BUCKET
  const unavailable = await call(prepare,admin)
  process.env.MEDUSA_MEDIA_PROVIDER = 'cos'
  const disabled = await call(prepare,admin)
  assert.deepEqual([missing.status,unavailable.status,disabled.status],[409,502,503])
  for (const response of [missing,unavailable,disabled]) {
    assert.doesNotMatch(response.data.message,/cloudflare|r2/i)
    assert.match(response.data.message,/please (upload|try)/i)
  }
})
