const assert = require('node:assert/strict')
const { test } = require('node:test')
const { execFileSync } = require('node:child_process')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const sharp = require('sharp')
const { workspace, gif } = require('./media-fixtures.cjs')

// Run the built CLI with a fake transport, keeping the production R2-only URL check enabled.
function transport() {
  const assert = require('node:assert/strict')
  const fs = require('node:fs')
  const cdn = 'https://img.3654u.top/test_c365/medusa/'
  const fail = process.env.BANNER_FAIL
  const calls = []
  const snapshot = { revision: 'r1', server_now: '2027-01-01T00:00:00Z',
    slides: [{ id: 'a', image_url: 'https://example.org/old?v=5', title: 'Keep' }] }
  let pending
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    const headers = new Headers(init.headers)
    const put = init.method === 'PUT'
    const body = !put && init.body ? JSON.parse(init.body) : undefined
    const path = url.pathname.replace('/admin/catalog-cli/banners', '')
    calls.push({ method: init.method, path, body })
    fs.writeFileSync('calls.json', JSON.stringify(calls))
    assert.equal(init.redirect, 'error')
    if (put) {
      assert.equal(url.href, pending.upload_url)
      assert.deepEqual([...headers], [['content-type', pending.content_type]])
      assert.equal(init.body.length, pending.content_length)
      fs.writeFileSync(pending.slot + '.put', init.body)
      return new Response(null, { status: fail === 'put' && pending.slot === 'mobile' ? 403 : 200 })
    }
    assert.equal(url.origin, 'https://api.invalid')
    assert.equal(headers.get('authorization'), 'Bearer cli-login')
    assert.equal(headers.get('x-d4u-cli-command'), 'banner ' + process.argv[3])
    assert.ok(headers.has('x-d4u-cli-version'))
    if (path === '' && init.method === 'GET') return Response.json(snapshot)
    assert.equal(init.method, 'POST')
    if (path === '/media/prepare') {
      assert.deepEqual(Object.keys(body).sort(), ['content_length','content_type','filename','height','kind','slot','width'])
      const stage = body.kind === 'image' ? 'pending-media/admin-product-' : 'pending-video/video-'
      const origin = fail === 'host' ? 'https://api.invalid' : 'https://' + 'f'.repeat(32) + '.r2.cloudflarestorage.com'
      const signed = '?X-Amz-Signature=private-signature&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost'
      const upload_url = origin + '/bucket/test_c365/medusa/' + stage + 'abc.' + body.filename.split('.').pop() +
        (fail === 'unsigned' ? '' : signed)
      pending = { ...body, upload_url, upload_ticket: 'private-receipt-' + body.slot }
      return Response.json({ method: 'PUT', upload_url, upload_ticket: pending.upload_ticket,
        headers: { 'content-type': body.content_type, ...(fail === 'headers' && { Authorization: 'secret' }) } })
    }
    if (path === '/media/complete') {
      const { slot, kind, width, height, upload_ticket, filename } = pending
      assert.deepEqual(body, { slot, kind, width, height, upload_ticket })
      const url = fail === 'cdn' ? 'https://other.example/' + filename :
        fail === 'env' ? cdn.replace('test_', '') + filename : fail === 'staging' ? cdn + 'pending-media/' + filename : cdn + filename
      return Response.json({ url })
    }
    assert.equal(path, '')
    assert.deepEqual(Object.keys(body).sort(), ['revision', 'slides'])
    assert.equal(body.revision, snapshot.revision)
    if (fail === 'conflict') return Response.json({ code: 'CONFIG_CHANGED' }, { status: 409 })
    return Response.json({ ...snapshot, revision: 'r2', slides: body.slides })
  }
}

function fixture(t) {
  const { dir, read, put, run } = workspace(t)
  const hook = join(dir, 'transport.cjs')
  writeFileSync(hook, '(' + transport.toString() + ')()')
  const env = { D4U_TOKEN: 'cli-login', D4U_API_URL: 'https://api.invalid', NODE_OPTIONS: '--require "' + hook + '"' }
  async function command(args, code = 0, extra = {}) {
    put('calls.json', [])
    const output = await run(['banner', ...args], { code, env: { ...env, ...extra } })
    assert.doesNotMatch(JSON.stringify(output), /cli-login|private-signature|private-receipt|cloudflarestorage/)
    return output
  }
  return { put, dir, command, calls: () => read('calls.json'), bytes: slot => readFileSync(join(dir, slot + '.put')) }
}

const rgb = (width, height) => sharp({ create: { width, height, channels: 3, background: 'crimson' } })

test('banner upload uses oriented q82 WebP at both long-edge limits and never writes settings', async t => {
  const { put, command, calls, bytes } = fixture(t)
  const raw = await rgb(2400, 1200).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  put('photo.jpg', raw)
  const { media } = await command(['upload', '--pc-file', 'photo.jpg', '--mobile-file', 'photo.jpg'])
  assert.equal(media.length, 2)
  for (const item of media) {
    const edge = item.slot === 'pc' ? 2048 : 1200
    const expected = await sharp(raw).rotate().resize({ height: edge }).webp({ quality: 82 }).toBuffer()
    assert.deepEqual(bytes(item.slot), expected)
    assert.deepEqual([item.strategy, item.width, item.height], ['webp_compressed', edge / 2, edge])
    assert.deepEqual([item.before_bytes, item.after_bytes], [raw.length, expected.length])
    assert.equal(item.url, 'https://img.3654u.top/test_c365/medusa/banner-' + item.slot + '.webp')
  }
  assert.deepEqual(calls().map(c => c.method === 'PUT' ? 'PUT' : c.path), [
    '/media/prepare', 'PUT', '/media/complete', '/media/prepare', 'PUT', '/media/complete',
  ])
})

test('add schedules both original and animated artwork in one write and update keeps unrelated fields', async t => {
  const { put, command, calls, bytes } = fixture(t)
  const small = await rgb(2, 2).webp({ lossless: true }).toBuffer()
  const animated = Buffer.concat([gif.subarray(0, -1), gif.subarray(19)])
  put('small.webp', small)
  put('motion.gif', animated)
  const added = await command(['add', '--pc-file', 'small.webp', '--mobile-file', 'motion.gif',
    '--position', '1', '--starts-at', '2027-01-02 08:00', '--revision', 'r1'])
  assert.deepEqual(added.media.map(m => m.strategy), ['original_kept', 'gif_passthrough'])
  assert.deepEqual(bytes('pc'), small)
  assert.deepEqual(bytes('mobile'), animated)
  assert.equal(added.slides[0].status, 'scheduled')
  assert.equal(added.slides[0].starts_at, '2027-01-02T00:00:00.000Z')
  assert.equal(added.slides[0].pc_image_url, added.media[0].url)
  assert.equal(added.slides[0].mobile_image_url, added.media[1].url)
  assert.equal(added.slides[1].image_url, 'https://example.org/old?v=5')
  assert.deepEqual(calls().map(c => c.method), ['GET','POST','PUT','POST','POST','PUT','POST','POST'])
  const raw = await rgb(300, 150).png().toBuffer()
  put('poster.png', raw)
  const updated = await command(['update', 'a', '--mobile-file', 'poster.png', '--no-compress', '--link', '/shop'])
  assert.deepEqual(bytes('mobile'), raw)
  assert.equal(updated.media[0].content_type, 'image/png')
  assert.equal(updated.media[0].strategy, 'original_kept')
  assert.equal(updated.slides[0].title, 'Keep')
  assert.equal(updated.slides[0].mobile_image_url, updated.media[0].url)
  assert.equal(updated.slides[0].click_action, 'link')
  assert.deepEqual(calls().map(c => c.method), ['GET','POST','PUT','POST','POST'])
})

test('file dry runs encode locally without credentials, network, upscaling or placeholder URLs', async t => {
  const { put, command, calls } = fixture(t)
  put('small.jpg', await rgb(400, 300).jpeg().toBuffer())
  for (const args of [['upload'], ['add'], ['update', 'a']]) {
    const result = await command([...args, '--pc-file', 'small.jpg', '--dry-run'], 0, { D4U_TOKEN: '' })
    assert.equal(result.dry_run, true)
    assert.equal(result.media[0].strategy, 'webp_compressed')
    assert.deepEqual([result.media[0].width, result.media[0].height], [400, 300])
    assert.equal(result.media[0].url, undefined)
    assert.deepEqual(calls(), [])
  }
  await command(['update', 'a', '--pc-file', 'small.jpg', '--click-action', 'invalid', '--dry-run'], 1)
  assert.deepEqual(calls(), [])
})

test('file and URL pairs conflict before any request and all files are checked before upload', async t => {
  const { put, command, calls } = fixture(t)
  for (const slot of ['pc', 'mobile', 'video', 'pc-video', 'mobile-video']) {
    const url = slot.endsWith('video') ? slot : slot + '-image'
    const result = await command(['add', '--' + slot + '-file', 'missing', '--' + url, 'https://example.org/a'], 1)
    assert.match(result.error, /mutually exclusive/)
    assert.deepEqual(calls(), [])
  }
  put('art.gif', gif)
  put('large.gif', Buffer.concat([gif, Buffer.alloc(10 * 1024 ** 2)]))
  put('large.jpg', Buffer.concat([await rgb(8, 8).jpeg().toBuffer(), Buffer.alloc(10 * 1024 ** 2)]))
  put('fake.png', gif)
  for (const args of [['upload'], ['upload', '--pc-file', 'fake.png', '--no-compress'],
    ['update', 'a', '--pc-file', 'art.gif', '--mobile-file', 'large.gif'],
    ['upload', '--pc-file', 'large.jpg', '--no-compress']]) {
    const result = await command(args, 1)
    if (args.some(arg => arg.startsWith('large.'))) assert.match(result.error, /10 MiB/)
    assert.deepEqual(calls(), [])
  }
  const compressed = await command(['upload', '--pc-file', 'large.jpg', '--dry-run'])
  assert.equal(compressed.media[0].strategy, 'webp_compressed')
  assert.deepEqual(calls(), [])
})

test('invalid PUT targets, failed transfers, untrusted completion URLs and stale revisions cannot save slides', async t => {
  const { put, command, calls } = fixture(t)
  put('art.gif', gif)
  const args = ['update', 'a', '--pc-file', 'art.gif', '--mobile-file', 'art.gif']
  await command([...args, '--revision', 'stale'], 1)
  assert.deepEqual(calls().map(c => c.method), ['GET'])
  const conflict = await command(args, 1, { BANNER_FAIL: 'conflict' })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.code, 'CONFIG_CHANGED')
  assert.deepEqual(calls().filter(c => !c.path).map(c => c.method), ['GET', 'POST'])
  for (const failure of ['host', 'unsigned', 'headers', 'put', 'cdn', 'env', 'staging']) {
    const result = await command(args, 1, { BANNER_FAIL: failure })
    assert.match(result.error, /R2|PUT|published banner URL/)
    assert.equal(calls().some(c => c.path === '' && c.method === 'POST'), false)
    if (['host','unsigned','headers'].includes(failure)) assert.ok(!calls().some(c => c.method === 'PUT'))
    if (failure === 'put') assert.equal(calls().at(-1).method, 'PUT')
  }
})

test('video files require ffmpeg and all three slots publish verified H.264/AAC MP4', async t => {
  const { dir, command, calls } = fixture(t)
  execFileSync('ffmpeg', ['-nostdin','-v','error','-f','lavfi','-i','color=red:s=320x180:r=5',
    '-f','lavfi','-i','anullsrc','-t','0.4','-c:v','mpeg4','-c:a','aac',join(dir, 'clip.mov')])
  const args = ['update', 'a', '--pc-video-file', 'clip.mov', '--mobile-video-file', 'clip.mov', '--video-file', 'clip.mov']
  assert.match((await command(args, 1)).error, /requires ffmpeg/)
  assert.deepEqual(calls(), [])
  const result = await command(args, 0, { D4U_FFMPEG_PATH: 'ffmpeg' })
  assert.equal(result.media.length, 3)
  for (const item of result.media) {
    assert.equal(result.slides[0][item.slot.replace('-', '_') + '_url'], item.url)
    assert.deepEqual([item.width, item.height, item.strategy], [320, 180, 'mp4_transcoded'])
    const probe = execFileSync('ffprobe', ['-v','error','-show_streams','-of','json',join(dir, item.slot + '.put')])
    assert.deepEqual(JSON.parse(probe).streams.map(s => s.codec_name), ['h264', 'aac'])
  }
})
