import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { StoriesMediaPrepareRequestSchema } from '../src/shared/contracts/stories'
import { storyUpload } from '../src/lib/r2-story-upload'

function rotatedVideo() {
  const b = Buffer.alloc(148)
  function box(offset:number,length:number,type:string) {
    b.writeUInt32BE(length,offset)
    b.write(type,offset+4)
  }
  box(0,12,'ftyp'); box(12,136,'moov'); box(20,128,'trak'); box(28,92,'tkhd')
  b.writeInt32BE(65536,80); b.writeInt32BE(-65536,88)
  b.writeUInt32BE(1280*65536,112); b.writeUInt32BE(720*65536,116)
  box(120,28,'mdia'); box(128,20,'hdlr'); b.write('vide',144)
  return b
}

function poster() {
  const b = Buffer.alloc(30)
  b.write('RIFF....WEBPVP8X')
  b.writeUInt32LE(22,4)
  b.writeUInt32LE(10,16)
  b.writeUIntLE(719,24,3)
  b.writeUIntLE(1279,27,3)
  return b
}

for (const kind of ['video','poster'] as const) test('Stories '+kind+' binds scope and verifies staged media before immutable copy',async t=>{
  const env = process.env
  process.env = { BUSINESS_ENVIRONMENT:'test',R2_ENDPOINT:'https://'+'0'.repeat(32)+'.r2.cloudflarestorage.com',
    R2_BUCKET:'fixture',R2_ACCESS_KEY_ID:'fixture',R2_SECRET_ACCESS_KEY:'fixture',COOKIE_SECRET:'fixture' }
  t.after(()=>{process.env=env})
  const video = kind === 'video'
  const bytes = video ? rotatedVideo() : poster()
  const content_type = video ? 'video/mp4' : 'image/webp'
  const params = { placement:'high-custom',kind,content_type,content_length:bytes.length }
  for (const patch of [{content_type:'image/jpeg'},{content_length:11},{content_length:(video ? 50 : 10)*1024**2+1}])
    assert.throws(()=>StoriesMediaPrepareRequestSchema.parse({...params,...patch}))
  const prepared = await storyUpload('alice',StoriesMediaPrepareRequestSchema.parse(params))
  assert.ok('upload_url' in prepared)
  const url = new URL(prepared.upload_url)
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'),'content-length;content-type;host')
  assert.ok(url.pathname.startsWith('/fixture/test_c365/medusa/pending-'))
  const request = { placement:'high-custom',kind,upload_ticket:prepared.upload_ticket } as const
  await assert.rejects(storyUpload('bob',request),{status:400})
  await assert.rejects(storyUpload('alice',{...request,placement:'homepage'}),{status:400})
  let published = false, data = Buffer.alloc(bytes.length), deletes = 0, copies = 0
  let mime = 'text/plain'
  t.mock.method(S3Client.prototype,'send',async command=>{
    const meta = { ETag:'tag',ContentLength:data.length,ContentType:mime }
    if (command instanceof HeadObjectCommand) {
      if (!published && command.input.Key?.includes('/stories/')) throw {$metadata:{httpStatusCode:404}}
      return meta
    }
    if (command instanceof GetObjectCommand) {
      assert.equal(command.input.IfMatch,'tag')
      assert.equal(command.input.Range,'bytes=0-65535')
      return {...meta,ContentRange:'bytes 0-'+(data.length-1)+'/'+data.length,Body:Readable.from([data])}
    }
    if (command instanceof CopyObjectCommand) {
      assert.equal(command.input.CopySource,url.pathname)
      assert.equal(command.input.CopySourceIfMatch,'tag')
      assert.equal(command.input.CacheControl,'public, max-age=31536000, immutable')
      assert.equal(command.input.ContentType,content_type)
      published=true
      copies++
      return {}
    }
    if (command instanceof DeleteObjectCommand) {
      assert.equal('/fixture/'+command.input.Key,url.pathname)
      deletes++
      return {}
    }
    assert.fail('Unexpected S3 command')
  })
  await assert.rejects(storyUpload('alice',request),{status:409})
  mime=content_type
  await assert.rejects(storyUpload('alice',request),{status:400})
  assert.equal(copies,0)
  data=bytes
  const result = await storyUpload('alice',request)
  assert.ok('url' in result)
  assert.ok(result.url.startsWith('https://img.3654u.top/test_c365/medusa/stories/story-'))
  assert.deepEqual([result.width,result.height],[720,1280])
  assert.equal(deletes,3)
  assert.deepEqual(await storyUpload('alice',request),result)
  assert.equal(copies,1)
})
