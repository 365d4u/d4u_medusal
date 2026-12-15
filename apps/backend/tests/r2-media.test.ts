import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { Modules, createMedusaContainer } from '@medusajs/framework/utils'
import { asValue } from 'awilix'
import type { LocalFileServiceOptions } from '@medusajs/framework/types'
import FileModule from '@medusajs/file'
import { POST as uploadReviewMedia } from '../src/api/store/review-media/route'
import { mediaFileProvider, publicMediaLocation, r2FileOptions, validReviewMedia } from '../src/lib/media-storage'
import R2FileProvider from '../src/modules/r2-file/service'
import { LocalFileService, resolveS3FileService } from '../src/lib/medusa-file-providers'

const { POST: uploadAdminMedia } = require(join(dirname(require.resolve('@medusajs/medusa/package.json')),
  'dist/api/admin/uploads/route.js'))

const env = {
  BUSINESS_ENVIRONMENT: 'test',
  NODE_ENV: 'production',
  STOREFRONT_URL: 'https://testmedusa.365d4u.com',
  R2_ENDPOINT: 'https://00000000000000000000000000000000.r2.cloudflarestorage.com/',
  R2_BUCKET: 'synthetic-public',
  R2_ACCESS_KEY_ID: 'public-fixture-id',
  R2_SECRET_ACCESS_KEY: 'public-fixture-secret',
}
const production = {
  ...env,
  BUSINESS_ENVIRONMENT: 'production',
  STOREFRONT_URL: 'https://medusa.365d4u.com',
}
const privateEnv = {
  ...env,
  R2_PRIVATE_BUCKET: 'synthetic-private',
  R2_PRIVATE_ACCESS_KEY_ID: 'private-fixture-id',
  R2_PRIVATE_SECRET_ACCESS_KEY: 'private-fixture-secret',
}
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/YxQAAAAASUVORK5CYII=', 'base64')
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')

type Request = {
  hostname: string
  path: string
  method: string
  body: Buffer
  headers: Record<string, string>
}

function storage(settings: NodeJS.ProcessEnv = env, localOptions?: LocalFileServiceOptions) {
  const requests: Request[] = []
  const objects = new Map<string, { body: Buffer; mime: string }>()
  const options = r2FileOptions(settings)
  if (options.existingLocalFiles && localOptions) options.existingLocalFiles = localOptions
  for (const client of [options.publicFiles, options.privateFiles]) {
    if (!client) continue
    // Replace the AWS HTTP transport before constructing either SDK client.
    client.additional_client_config!.requestHandler = {
      handle: async (request: Request) => {
        requests.push(request)
        if (request.method === 'PUT') {
          objects.set(request.path, { body: Buffer.from(request.body), mime: request.headers['content-type'] })
          return { response: { statusCode: 200, headers: {} } }
        }
        if (request.method === 'DELETE') {
          objects.delete(request.path)
          return { response: { statusCode: 204, headers: {} } }
        }
        const record = objects.get(request.path)
        if (request.method === 'GET' && record) {
          return { response: { statusCode: 200, headers: { 'content-type': record.mime },
            body: Readable.from([record.body]) } }
        }
        throw new Error('Unexpected mock transport operation')
      },
    }
  }
  const provider = new R2FileProvider({ logger: {} as any }, options)
  const scope = createMedusaContainer()
  const fileService = new FileModule.service({ fileProviderService: provider } as any)
  scope.register({ [Modules.FILE]: asValue(fileService) })
  return { provider, scope, requests, objects }
}

function response() {
  let status = 200
  let value: any
  const res: any = {
    status: (current: number) => { status = current; return res },
    json: (data: unknown) => { value = data; return res },
  }
  return { res, status: () => status, value: () => value }
}

test('R2 configuration selects distinct validated prefixes and an account HTTPS endpoint', () => {
  const testFiles = r2FileOptions(env).publicFiles
  const prodFiles = r2FileOptions(production).publicFiles
  assert.equal(mediaFileProvider(env).id, 'r2')
  assert.equal(testFiles.prefix, 'test_c365/medusa/')
  assert.equal(prodFiles.prefix, 'c365/medusa/')
  assert.equal(testFiles.file_url, 'https://img.3654u.top')
  assert.equal(testFiles.region, 'auto')
  assert.equal(testFiles.acl, false)
  assert.equal(testFiles.additional_client_config?.forcePathStyle, true)
  assert.deepEqual(publicMediaLocation({ BUSINESS_ENVIRONMENT:'test', STOREFRONT_URL:env.STOREFRONT_URL }),
    { fileUrl:'https://img.3654u.top', prefix:'test_c365/medusa/' })
  assert.throws(() => r2FileOptions({ ...env, BUSINESS_ENVIRONMENT: undefined }), /BUSINESS_ENVIRONMENT/)
  assert.throws(() => r2FileOptions({ ...env, BUSINESS_ENVIRONMENT: 'production' }), /STOREFRONT_URL/)
  assert.throws(() => r2FileOptions({ ...env, R2_PREFIX: 'c365/medusa/' }), /R2_PREFIX/)
  assert.throws(() => r2FileOptions({ ...production, R2_PREFIX: 'test_c365/medusa/' }), /R2_PREFIX/)
  assert.throws(() => r2FileOptions({ ...env, R2_ENDPOINT: 'https://example.com' }), /R2_ENDPOINT/)
  assert.throws(() => r2FileOptions({ ...env, R2_PUBLIC_URL: 'https://example.com' }), /R2_PUBLIC_URL/)
  assert.throws(() => r2FileOptions({ ...env, R2_ACCESS_KEY_ID: '' }), /R2_ACCESS_KEY_ID/)
  assert.throws(() => r2FileOptions({ ...privateEnv, R2_PRIVATE_BUCKET: env.R2_BUCKET }), /must differ/)
  assert.throws(() => r2FileOptions({ ...privateEnv, MEDUSA_NONMEDIA_PROVIDER:'medusa-local' }), /one Medusa/)
  assert.throws(() => mediaFileProvider({ ...env, MEDUSA_MEDIA_PROVIDER: 'local' }), /MEDUSA_MEDIA_PROVIDER/)
  assert.equal(mediaFileProvider({
    MEDUSA_MEDIA_PROVIDER: 'cos', COS_SECRET_ID: 'fixture-id', COS_SECRET_KEY: 'fixture-secret',
    COS_BUCKET: 'fixture-123456', COS_REGION: 'na-siliconvalley', COS_PUBLIC_URL: 'https://img.365d4u.com',
    COS_PREFIX: 'c365/medusa/test/',
  }).id, 'cos')
})

test('Native admin gallery upload uses R2 signed path-style traffic and returns the public object URL', async () => {
  const { scope, requests, objects } = storage()
  const result = response()
  await uploadAdminMedia({
    scope,
    files: [{ originalname: 'gallery 花.png', mimetype: 'image/png', buffer: png }],
  } as any, result.res)
  assert.equal(result.status(), 200)
  assert.equal(requests.length, 1)
  const [{ url, id }] = result.value().files
  assert.match(id, /^test_c365\/medusa\/gallery 花-[0-9A-HJKMNP-TV-Z]{26}\.png$/)
  assert.equal(url, 'https://img.3654u.top/' + id.split('/').map(encodeURIComponent).join('/'))
  const [sent] = requests
  assert.equal(sent.hostname, '00000000000000000000000000000000.r2.cloudflarestorage.com')
  assert.equal(sent.path, '/' + env.R2_BUCKET + new URL(url).pathname)
  assert.equal(sent.headers['x-amz-acl'], undefined)
  assert.match(sent.headers.authorization, /^AWS4-HMAC-SHA256 Credential=public-fixture-id\//)
  assert.equal(digest(objects.get(sent.path)!.body), digest(png))
  assert.equal(objects.get(sent.path)!.mime, 'image/png')
})

test('Review route uploads to the active namespace and rejects cross-environment feedback', async () => {
  const { scope, requests, objects } = storage(production)
  const auth_context = { actor_type: 'customer', actor_id: 'r2-customer' }
  const result = response()
  await uploadReviewMedia({ auth_context, scope, body: png } as any, result.res)
  assert.equal(result.status(), 200)
  const media = result.value()
  assert.match(media.url, /^https:\/\/img\.3654u\.top\/c365\/medusa\/review-/)
  assert.equal(validReviewMedia(media, production), true)
  assert.equal(validReviewMedia(media, env), false)
  assert.equal(validReviewMedia({ ...media, url: media.url.replace('/review-', '/via/%2e%2e/review-') }, production), false)
  assert.equal(validReviewMedia({ ...media, url: media.url + '?x=1' }, production), false)
  assert.equal(validReviewMedia({ ...media, type: 'video' }, production), false)
  assert.equal(digest(objects.get(requests[0].path)!.body), digest(png))
  const video = Buffer.from('000000146674797069736f6d0000020069736f6d', 'hex')
  const videoResult = response()
  await uploadReviewMedia({ auth_context, scope, body: video } as any, videoResult.res)
  assert.equal(videoResult.status(), 200)
  assert.equal(videoResult.value().type, 'video')
  assert.equal(validReviewMedia(videoResult.value(), production), true)
  assert.equal(objects.get(requests[1].path)!.mime, 'video/mp4')
  assert.equal(digest(objects.get(requests[1].path)!.body), digest(video))
  const invalid = response()
  await uploadReviewMedia({ auth_context, scope, body: Buffer.from('<html>invalid content</html>') } as any, invalid.res)
  assert.equal(invalid.status(), 400)
  assert.equal(requests.length, 2)
})

test('R2 prevents writes and deletes outside the environment and keeps non-public bytes in the private bucket', async () => {
  const { provider, requests, objects } = storage(privateEnv)
  const doc = Buffer.from('id,order\nfixture,1\n')
  const { writeStream, promise } = await provider.getUploadStream({
    filename: 'orders.csv', mimeType: 'text/csv',
  })
  writeStream.end(doc)
  const { key: privateKey } = await promise
  assert.match(privateKey, /^test_c365\/medusa-private\//)
  const [saved] = requests
  assert.match(saved.path, /^\/synthetic-private\/test_c365\/medusa-private\//)
  assert.equal(saved.headers['cache-control'], 'private, no-store')
  assert.equal(objects.get(saved.path)!.body.toString(), doc.toString())
  const link = new URL(await provider.getPresignedDownloadUrl({ fileKey: privateKey }))
  assert.equal(link.hostname, saved.hostname)
  assert.equal(link.pathname, saved.path)
  assert.ok(link.searchParams.has('X-Amz-Signature'))
  await assert.rejects(provider.upload({filename:'product.csv', mimeType:'text/csv', content:'data', access:'public'}), /image or video/)
  await assert.rejects(provider.getPresignedUploadUrl({
    filename: '../forbidden.png', mimeType: 'image/png', access: 'public',
  }), /Invalid R2 upload filename/)
  await assert.rejects(provider.delete([{ fileKey: privateKey }, { fileKey: 'c365/medusa/other.png' }]), /outside/)
  await assert.rejects(provider.getAsBuffer({ fileKey: 'test_c365/other-project/file.png' }), /outside/)
  assert.equal(requests.length, 1)
  await provider.delete({ fileKey: privateKey })
  assert.equal(requests[1].method, 'DELETE')
  assert.ok(!objects.has(saved.path))

  const publicOnly = storage()
  await assert.rejects(publicOnly.provider.upload({ filename: 'job.json', mimeType: 'application/json', content: '{}' }),
    /Private Medusa storage is not configured/)
  assert.equal(publicOnly.requests.length, 0)
})

test('Production can retain the original Medusa local import/export backend and existing keys', async t => {
  const temporary = await mkdtemp(join(tmpdir(),'medusa-local-files-'))
  t.after(async () => rm(temporary,{ recursive:true, force:true }))
  const localOptions = { upload_dir:temporary, private_upload_dir:temporary, backend_url:'http://localhost:9000/static' }
  const existing = new LocalFileService({},localOptions)
  const oldReport = await existing.upload({ filename:'existing-orders.csv', mimeType:'text/csv', content:'order,old' })
  const {provider,requests} = storage({ ...production, MEDUSA_NONMEDIA_PROVIDER:'medusa-local' },localOptions)
  assert.equal((await provider.getAsBuffer({fileKey:oldReport.key})).toString(),'order,old')
  assert.equal(await provider.getPresignedDownloadUrl({fileKey:oldReport.key}),oldReport.url)
  assert.deepEqual(await provider.getPresignedUploadUrl({
    filename:'new-import.csv',mimeType:'text/csv',access:'private',
  }),{ url:'/admin/uploads',key:'new-import.csv' })
  const imported = await provider.upload({ filename:'new-import.csv',mimeType:'text/csv',access:'public',content:'id,new' })
  assert.equal((await provider.getAsBuffer({fileKey:imported.key})).toString(),'id,new')
  const {writeStream,promise}=await provider.getUploadStream({ filename:'new-orders.csv',mimeType:'text/csv' })
  writeStream.end('order,new')
  const report = await promise
  assert.equal((await provider.getAsBuffer({fileKey:report.key})).toString(),'order,new')
  assert.equal(requests.length,0)
  await assert.rejects(provider.getAsBuffer({fileKey:'test_c365/medusa/1234567890000-other.csv'}), /outside|not found|ENOENT/)
  await assert.rejects(provider.upload({ filename:'../outside.csv',mimeType:'text/csv',content:'bad' }), /Invalid Medusa local/)
  const media = await provider.upload({ filename:'gallery.png',mimeType:'image/png',access:'public',content:png.toString('base64') })
  assert.match(media.url,/^https:\/\/img\.3654u\.top\/c365\/medusa\//)
  assert.equal(requests.length,1)
  await provider.delete([{fileKey:oldReport.key},{fileKey:report.key},{fileKey:media.key}])
  await assert.rejects(provider.getAsBuffer({fileKey:oldReport.key}),{ code:'ENOENT' })
  assert.equal(requests[1].method,'DELETE')
})

test('Medusa file provider adapters resolve public exports and fail closed on invalid modules',()=>{
  const s3=resolveS3FileService()
  assert.equal(typeof s3,'function')
  assert.equal((s3 as any).identifier,'s3')
  assert.equal(typeof LocalFileService,'function')
  assert.throws(()=>resolveS3FileService({services:[]}),/Unable to resolve S3FileService/)
  assert.throws(()=>resolveS3FileService({services:[class UnrelatedProvider {}]}),/Unable to resolve S3FileService/)
})
