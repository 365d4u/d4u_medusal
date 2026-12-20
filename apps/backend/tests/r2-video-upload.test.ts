import assert from 'node:assert/strict'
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

test('publishes a size-bound browser R2 upload once and returns only the public video address', async t => {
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
      copiedKey = command.input.Key
      published = true
      return {}
    }
    if (command instanceof DeleteObjectCommand) return {}
    assert.fail('Unexpected S3 request')
  })
  const first = await call({ action: 'complete', receipt: prepared.data.receipt })
  assert.equal(first.status, 200)
  assert.deepEqual(first.data, { url: 'https://img.3654u.top/' + copiedKey, type: 'video' })
  assert.equal(validReviewMedia(first.data), true)
  assert.deepEqual(await call({ action: 'complete', receipt: prepared.data.receipt }), first)
  assert.equal(commands.mock.calls.filter(({ arguments: [command] }) => command instanceof CopyObjectCommand).length, 1)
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
