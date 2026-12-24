const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')
const sharp = require('sharp')
const { workspace, mock, sample, gif } = require('./media-fixtures.cjs')

const engine = { D4U_FFMPEG_PATH: 'ffmpeg' }
const digest = b => createHash('sha256').update(b).digest('hex')
const compress = ['media','compress']
const strict = '--require-prebuilt'
const review = { source_id: 'test-1', reviewer_name: 'Example', rating: 5, content: 'Great!' }
const daily = { source_id: 'job-1', product_code: 'Ring', completed_at: '2026-12-21T10:00:00+08:00' }
const product = { ...sample, images: [], catalog_cover_video: null, video: null }
const rgb = (width = 2300, height = 1150) => sharp({ create: { width, height, channels: 3, background: 'blue' } })
const ff = (dir, ...args) => execFileSync('ffmpeg', ['-nostdin','-v','error','-y', ...args], { cwd: dir })
function movie(dir, name = 'show.mov', color = 'blue', size = '1920x1200') {
  fs.writeFileSync(join(dir, 'private.txt'), ';FFMETADATA1\ntitle=SECRET\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=100\ntitle=SECRET')
  ff(dir, '-f','lavfi','-i','color=' + color + ':s=' + size + ':r=5','-f','lavfi','-i','sine=frequency=440',
    '-i','private.txt','-t','0.4','-map','0:v','-map','1:a','-map_metadata','2','-map_chapters','2',
    '-metadata','comment=SECRET','-metadata','location=+30.00+120.00/','-metadata:s:v','handler_name=SECRET',
    '-c:v','libx264','-c:a','aac',name)
}
const probe = path => JSON.parse(execFileSync('ffprobe', ['-v','error','-show_format','-show_streams','-show_chapters','-of','json',path]))

// Observe actual external encoder invocations independently of the CLI's counters.
function recordEncodes(dir) {
  const log = join(dir, 'encodes.log')
  const hook = join(dir, 'observe.cjs')
  fs.writeFileSync(hook, [
    'const record = name => require("node:fs").appendFileSync(' + JSON.stringify(log) + ', name + "\\n")',
    'const sharp = require(' + JSON.stringify(require.resolve('sharp')) + ')',
    'const webp = sharp.prototype.webp',
    'sharp.prototype.webp = function(...args) { record("image"); return webp.apply(this, args) }',
    'const cp = require("node:child_process").ChildProcess.prototype, original = cp.spawn',
    'cp.spawn = function(options) {',
    '  if (options.args.includes("libx264")) record("video")',
    '  return original.call(this, options)',
    '}',
  ].join('\n'))
  return { NODE_OPTIONS: '--require "' + hook + '"', log }
}

for (const [domain, name, source] of [
  ['catalog','product.json',{ ...product, images: ['front.jpg','motion.gif'], thumbnail: 'front.jpg', video: 'show.mov' }],
  ['reviews','review.json',{ ...review, media: ['front.jpg','motion.gif','show.mov'] }],
  ['daily','daily.json',{ ...daily, media: ['front.jpg','motion.gif','show.mov'] }],
]) test(domain + ' cold copy uploads exact marked bytes, with no encodes, then no PUTs', async t => {
  const { run, dir, put, read } = workspace(t)
  const { env, calls, uploads } = await mock(t)
  const { NODE_OPTIONS, log } = recordEncodes(dir)
  const options = { env: { ...engine, ...env, NODE_OPTIONS } }
  const raw = await rgb().withMetadata({ orientation: 6 }).withExifMerge({
    IFD0: { Artist: 'SECRET' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '1/1 2/1 3/1' },
  }).withXmp('<x>SECRET</x>').jpeg().toBuffer()
  put('front.jpg', raw)
  movie(dir)
  assert.ok(probe(join(dir, 'show.mov')).chapters.length)
  put('motion.gif', gif)
  put(name, source)
  put('.d4u-upload-cache.json', { old: {} })
  put('credentials.json', { token: 'SECRET' })
  const args = [...compress,'--manifest',name,'--out','built']
  const dry = await run([...args,'--dry-run'], options)
  assert.equal(dry.summary.encode_calls, 0)
  assert.ok(!fs.existsSync(join(dir,'built')))
  assert.ok(!fs.existsSync(log))
  const result = await run(args, options)
  assert.equal(calls.length, 0)
  assert.equal(result.summary.encode_calls, 2)
  assert.deepEqual(fs.readFileSync(log,'utf8').trim().split('\n'), ['image','video'])
  fs.unlinkSync(log)
  assert.deepEqual(fs.readFileSync(join(dir,'front.jpg')), raw)
  assert.deepEqual(read(name), source)
  const media = ['media/front.webp','media/motion.gif','media/show.mp4']
  assert.deepEqual(read('built/' + name), domain === 'catalog' ?
    { ...source, images: media.slice(0,2), thumbnail: media[0], video: media[2] } : { ...source, media })
  const meta = await sharp(join(dir,'built',media[0])).metadata()
  assert.equal(meta.height, domain === 'reviews' ? 1600 : 2048)
  assert.ok(!meta.exif && !meta.icc && !meta.xmpAsString.includes('SECRET'))
  assert.match(meta.xmpAsString, /d4u:v1:webp-\d+-q82:[a-f0-9]{64}/)
  const video = probe(join(dir,'built',media[2]))
  assert.equal(video.chapters.length, 0)
  assert.ok(!JSON.stringify(video).includes('SECRET') && !video.format.tags.location)
  assert.match(video.format.tags.comment, /^d4u:v1:mp4-.*:[a-f0-9]{64}$/)
  assert.equal(video.streams[0].pix_fmt, 'yuv420p')
  assert.equal(video.streams[1].codec_name, 'aac')
  fs.cpSync(join(dir,'built'), join(dir,'fresh'), { recursive: true })
  for (const file of ['credentials.json','.d4u-upload-cache.json'])
    assert.equal(fs.existsSync(join(dir, 'fresh', file)), false)
  const push = [domain,'push','fresh']
  const preview = await run([...push,strict,'--dry-run'], options)
  assert.equal(preview.summary.prebuilt_reused, 2)
  assert.equal(calls.length, 0)
  const first = await run(push, options)
  assert.equal(first.summary.put_count, 3)
  assert.equal(first.summary.gif_passthrough, 1)
  assert.equal(first.summary.prebuilt_reused, 2)
  assert.equal(first.summary.image_encodes + first.summary.video_encodes, 0)
  assert.ok(first.media.every(m => !m.cached && m.uploaded))
  assert.equal(uploads.length, 3)
  for (const upload of uploads) {
    assert.equal(digest(upload.content), digest(fs.readFileSync(join(dir,'fresh/media',upload.filename))))
    if (upload.filename === 'motion.gif') assert.deepEqual(upload.content, gif)
  }
  if (domain === 'catalog') {
    const body = calls.find(c=>c.action==='products/upsert').body
    assert.deepEqual([body.image_width,body.image_height],[meta.width,meta.height])
    assert.deepEqual([body.detail_video_width,body.detail_video_height],[video.streams[0].width,video.streams[0].height])
    assert.deepEqual(body.gallery_images.map(m=>[m.width,m.height]),[[meta.width,meta.height],[1,1]])
    const cache = read('fresh/.d4u-upload-cache.json')
    for (const row of Object.values(Object.values(cache)[0])) {
      assert.ok(row.width && row.height)
      delete row.width
      delete row.height
    }
    put('fresh/.d4u-upload-cache.json',cache)
  }
  const second = await run([...push,strict], { env: { ...env, NODE_OPTIONS } })
  assert.equal(second.summary.url_cache_hit, 3)
  assert.ok(Object.values(Object.values(read('fresh/.d4u-upload-cache.json'))[0]).every(row=>row.width && row.height))
  assert.equal(second.summary.put_count, 0)
  assert.ok(second.media.every(m => m.cached && !m.uploaded))
  assert.ok(!fs.existsSync(log))
  assert.equal(uploads.length, 3)
  const forced = await run([...push,'--force-compress'], options)
  assert.equal(forced.summary.put_count, 3)
  assert.equal(forced.summary.encoded, 2)
  assert.deepEqual(fs.readFileSync(log,'utf8').trim().split('\n').sort(), ['image','video'])
  assert.match((await run([...push,strict,'--force-compress'], { code: 1 })).error, /mutually exclusive/)
})

test('target limits govern both reuse directions, cover vs detail and missing tools', async t => {
  const { run, dir, put } = workspace(t)
  const { env, uploads } = await mock(t)
  const options = { env: { ...engine, ...env } }
  put('large.png', await rgb().png().toBuffer())
  movie(dir)
  for (const [target, profile, slot] of [['high','catalog','detail'],['small','reviews'],['cover','catalog','cover']]) {
    await run([...compress,'large.png','show.mov','--out',target,'--profile',profile,...(slot ? ['--slot',slot] : [])], options)
  }
  put('review.json', { ...review, media: ['high/large.webp','high/show.mp4'] })
  const push = ['reviews','push','.']
  const bad = await run([...push,strict], { env, code: 1 })
  assert.match(bad.error, /large.webp.*1600px/)
  assert.match(bad.error, /show.mp4.*720px/)
  assert.equal(bad.summary.failed, 2)
  assert.equal(uploads.length, 0)
  const normalized = await run(push, options)
  assert.equal(normalized.summary.encoded, 2)
  assert.equal((await sharp(uploads.find(u => u.kind === 'image').content).metadata()).width, 1600)
  put('uploaded.mp4', uploads.find(u => u.kind === 'video').content)
  assert.equal(probe(join(dir,'uploaded.mp4')).streams[0].height,720)
  put('product.json', { ...product, images: ['small/large.webp'], video: 'small/show.mp4' })
  const lower = await run(['catalog','push','.',strict], { env })
  assert.equal(lower.summary.prebuilt_reused, 2)
  assert.ok(lower.media.every(m => m.reason.includes('lower-spec')))
  assert.equal(lower.summary.encode_calls, 0)
  put('review.json', { ...review, media: ['cover/show.mp4'] })
  const missing = { code: 1, env: { ...options.env, D4U_FFPROBE_PATH: '__MISSING__' } }
  for (const args of [push, [...push,strict], ['reviews','validate','.','--offline'], [...push,'--dry-run']]) {
    const result = await run(args, missing)
    assert.match(result.error, /ffprobe required/)
    assert.equal(result.summary.encode_calls + result.summary.put_count, 0)
  }
  const cover = await run([...push,strict], { env })
  assert.equal(cover.summary.prebuilt_reused, 1)
  assert.equal(cover.summary.encode_calls, 0)
})

test('ffprobe can resolve beside ffmpeg without PATH and invalid explicit probe cannot cause an encode', async t => {
  const { dir, put, run } = workspace(t)
  const { env, uploads } = await mock(t)
  movie(dir)
  await run([...compress,'show.mov','--profile','reviews','--out','built'],{ env: engine })
  put('review.json',{ ...review, media: ['built/show.mp4'] })
  const ffmpeg = join(dir,'custom-encoder')
  const ffprobe = join(dir,'ffprobe')
  fs.writeFileSync(ffmpeg,'#!/bin/sh\nexit 0\n',{mode:0o700})
  fs.symlinkSync(execFileSync('which',['ffprobe'],{encoding:'utf8'}).trim(),ffprobe)
  const bare = { ...env, D4U_FFMPEG_PATH: ffmpeg, D4U_FFPROBE_PATH: '', PATH: '' }
  const preview = await run(['reviews','push','.',strict,'--dry-run'],{ env: bare })
  assert.equal(preview.summary.prebuilt_reused,1)
  const broken = await run(['reviews','push','.'],{ code: 1, env:{ ...bare, D4U_FFPROBE_PATH: ffmpeg } })
  assert.match(broken.error, /Invalid ffprobe response/)
  assert.equal(broken.summary.encode_calls + uploads.length,0)
})

test('batch preflight rejects modified bytes, preserved XMP and unmarked files before any PUT', async t => {
  const { dir, put, run } = workspace(t)
  const { env, calls, uploads } = await mock(t)
  movie(dir)
  put('original.png', await rgb().png().toBuffer())
  await run([...compress,'original.png','show.mov','--profile','reviews','--out','good'], { env: engine })
  const image = fs.readFileSync(join(dir,'good/original.webp'))
  const video = fs.readFileSync(join(dir,'good/show.mp4'))
  put('good/review.json', { ...review, media: ['original.webp','show.mp4'] })
  fs.mkdirSync(join(dir,'later'))
  const edited = await sharp(image).resize(400).keepXmp().webp({quality:50}).toBuffer()
  assert.deepEqual((await sharp(edited).metadata()).xmp, (await sharp(image).metadata()).xmp)
  put('later/edited.webp', edited)
  video[video.length - 1] ^= 1
  put('later/video.mp4', video)
  put('later/plain.webp', await rgb(40,40).webp().toBuffer())
  put('later/review.json', { ...review, source_id: 'test-2', media: ['edited.webp','video.mp4','plain.webp'] })
  const result = await run(['reviews','push','.',strict], { code: 1, env: { ...env, ...engine } })
  assert.match(result.error, /edited.webp.*digest mismatch/)
  assert.match(result.error, /video.mp4.*digest mismatch/)
  assert.match(result.error, /plain.webp.*Unmarked/)
  assert.equal(result.summary.failed, 3)
  assert.equal(result.summary.put_count, 0)
  assert.equal(uploads.length + calls.length, 0)
  assert.ok(!fs.existsSync(join(dir,'.d4u-last-reviews-push.json')))
  const fixed = await run(['reviews','push','later'], { env: { ...env, ...engine } })
  assert.equal(fixed.summary.prebuilt_reused, 0)
  assert.equal(fixed.summary.encode_calls, 3)
})

test('offline naming, recursive exclusion, atomic conflicts and source protection', async t => {
  const { dir, put, run } = workspace(t)
  const { calls, uploads, env } = await mock(t)
  fs.mkdirSync(join(dir,'raw/nested'), { recursive: true })
  const input = await rgb(64,32).jpeg().toBuffer()
  put('raw/foo.jpg', input)
  put('raw/foo.png', await rgb(64,32).png().toBuffer())
  put('raw/foo.jpg.webp', await rgb(40,20).webp().toBuffer())
  put('raw/nested/clip.gif', gif)
  put('raw/ignore.json', {})
  const args = [...compress,'raw','--profile','catalog','--recursive','--out','raw/ready']
  const preview = await run([...args,'--dry-run'], { env })
  assert.ok(!fs.existsSync(join(dir,'raw/ready')))
  const first = await run(args, { env: { ...env, D4U_API_URL: 'invalid-api' } })
  const paths = first.media.map(m => m.output)
  assert.deepEqual(paths, preview.media.map(m => m.output))
  assert.equal(new Set(paths).size, 4)
  assert.ok(paths.includes('foo.jpg.webp') && paths.includes('foo.png.webp'))
  assert.ok(paths.some(p => /-[a-f0-9]{10}\.webp$/.test(p)))
  assert.deepEqual(fs.readFileSync(join(dir,'raw/ready/nested/clip.gif')), gif)
  assert.equal(first.summary.encoded, 3)
  assert.match((await run(args, { code: 1 })).error, /already exists/)
  assert.equal((await run([...args,'--force'])).media.length, 4)
  assert.deepEqual(fs.readFileSync(join(dir,'raw/foo.jpg')), input)
  const one = [...compress,'raw/foo.jpg.webp','--profile','catalog','--force']
  assert.match((await run([...one,'--out','raw'], { code: 1 })).error, /overwrite source/)
  fs.symlinkSync(join(dir,'raw'),join(dir,'alias'),'dir')
  for (const files of [[...one,'--out','alias/new'], [...compress,'alias/foo.jpg','--profile','daily']])
    assert.match((await run(files,{ code: 1 })).error, /Symbolic link/)
  put('raw/review.json', { ...review, media: ['../outside.jpg'] })
  assert.match((await run([...compress,'--manifest','raw/review.json'],{ code: 1 })).error, /relative file/)
  assert.equal(calls.length + uploads.length, 0)
  const plain = await run([...compress,'raw/foo.jpg','--profile','daily'])
  assert.equal(plain.media[0].output, 'foo.webp')
  assert.ok(fs.existsSync(join(dir,'d4u-ready/daily/foo.webp')))
})

test('manifest mapping keeps URLs and order, rejects bare catalog videos without a slot and animated WebP', async t => {
  const { dir, put, run, read } = workspace(t)
  const remote = 'https://img.365d4u.com/sample.webp'
  put('keep.gif', gif)
  put('title.png', await rgb(30,30).png().toBuffer())
  put('daily.json', { ...daily, media: ['title.png',remote,'keep.gif','title.png'] })
  await run([...compress,'--manifest','daily.json','--out','out'])
  assert.deepEqual(read('out/daily.json'), { ...daily, media: ['media/title.webp',remote,'media/keep.gif','media/title.webp'] })
  movie(dir)
  assert.match((await run([...compress,'show.mov','--profile','catalog'],{ code: 1 })).error, /--slot/)
  const raw = Buffer.concat([Buffer.alloc(48, 12),Buffer.alloc(48, 255)])
  const animated = await sharp(raw, { raw: { width: 4, height: 8, channels: 3, pageHeight: 4 } })
    .webp({ delay: [80,80], loop: 0 }).toBuffer()
  assert.equal((await sharp(animated).metadata()).pages,2)
  put('animation.webp', animated)
  put('daily.json', { ...daily, media: ['animation.webp'] })
  for (const args of [[...compress,'animation.webp','--profile','daily'], ['daily','validate','.','--offline']])
    assert.match((await run(args, { code: 1 })).error, /Animated WebP/)
})

test('duplicate stream across two prebuilt profiles, cached output and remux stops before encoding', async t => {
  const { dir, put, run, read } = workspace(t)
  const { env, uploads } = await mock(t)
  const opts = { env: { ...env, ...engine, ...recordEncodes(dir) } }
  movie(dir,'cover.mov')
  ff(dir,'-i','cover.mov','-map','0:v','-c','copy','remux.mp4')
  for (const [slot,source] of [['cover','cover.mov'],['detail','remux.mp4']]) {
    await run([...compress,source,'--profile','catalog','--slot',slot,'--out','built'], opts)
  }
  const hashes = Object.values(read('built/.d4u-media.json'))
  assert.equal(hashes.length, 2)
  assert.equal(hashes[0].source, hashes[1].source)
  assert.notEqual(hashes[0].output, hashes[1].output)
  fs.unlinkSync(opts.env.log)
  const push = ['catalog','push','built']
  put('built/product.json',{ ...product, catalog_cover_video: 'cover.mp4' })
  await run(push, opts)
  assert.equal(uploads.length,1)
  put('built/product.json',{ ...product, catalog_cover_video: 'cover.mp4', video:'remux.mp4' })
  for (const tools of [opts.env, env]) {
    const result = await run([...push,strict], { env: tools, code: 1 })
    assert.match(result.error, /identical/)
    assert.equal(result.summary.encode_calls + result.summary.put_count, 0)
  }
  // Reusing already built files in independent folders must retain the common source hash.
  for (const [slot,source] of [['cover','cover.mp4'],['detail','remux.mp4']]) {
    const copy = await run([...compress,'built/' + source,'--profile','catalog','--slot',slot,'--out',slot], { env })
    assert.equal(copy.summary.encode_calls,0)
    assert.equal(Object.values(read(slot + '/.d4u-media.json'))[0].source, hashes[0].source)
  }
  put('product.json',{ ...product, catalog_cover_video: 'cover/cover.mp4', video:'detail/remux.mp4' })
  assert.match((await run(['catalog','push','.',strict], { env, code: 1 })).error, /identical/)
  ff(dir,'-i','built/cover.mp4','-c','copy','-metadata','comment=other','built/wrapped.mp4')
  put('built/product.json',{ ...product, catalog_cover_video: 'cover.mp4', video:'wrapped.mp4' })
  assert.match((await run(push, { ...opts, code: 1 })).error, /identical/)
  assert.equal(uploads.length,1)
  assert.ok(!fs.existsSync(opts.env.log))
})

test('malformed or noncompliant containers cannot pass via a recomputed marker digest', async t => {
  const { dir, put, run } = workspace(t)
  const { env, uploads } = await mock(t)
  movie(dir)
  put('photo.png', await rgb().png().toBuffer())
  await run([...compress,'photo.png','show.mov','--profile','reviews','--out','built'],{ env: engine })
  const image = fs.readFileSync(join(dir,'built/photo.webp'))
  const movieBytes = fs.readFileSync(join(dir,'built/show.mp4'))
  function resign(b) {
    const marker = b.toString('latin1').match(/d4u:v1:[a-z0-9-]+:([a-f0-9]{64})/)
    const index = b.indexOf(marker[1])
    b.write('0'.repeat(64),index)
    b.write(digest(b),index)
    return b
  }
  const invalid = []
  function add(file, content) {
    invalid.push(file)
    put(file,content)
  }
  const brand = Buffer.from(movieBytes)
  brand.write('qt  ',8)
  add('badbrand.mp4',resign(brand))
  add('extra.mp4',resign(Buffer.concat([movieBytes,Buffer.from('XYZ')])))
  add('truncated.webp',image.subarray(0,image.length-4))
  const xmp = image.subarray(image.indexOf('XMP '))
  const duplicated = Buffer.concat([image,xmp])
  duplicated.writeUInt32LE(duplicated.length-8,4)
  add('duplicate.webp',duplicated)
  const fragmented = Buffer.from(movieBytes)
  fragmented.write('moof',fragmented.indexOf('free'))
  add('fragmented.mp4',resign(fragmented))
  const offset = movieBytes.indexOf('mdat') - 4
  const slow = Buffer.concat([movieBytes.subarray(0,32), movieBytes.subarray(offset), movieBytes.subarray(32,offset)])
  add('slow.mp4',resign(slow))
  const marker = movieBytes.toString('latin1').match(/d4u:v1:[a-z0-9-]+:[a-f0-9]{64}/)[0]
  ff(dir,'-f','lavfi','-i','color=s=128x128:r=5','-t','0.4','-c:v','libx264','-pix_fmt','yuv444p',
    '-movflags','+faststart','-metadata','comment='+marker,'pixel.mp4')
  add('pixel.mp4',resign(fs.readFileSync(join(dir,'pixel.mp4'))))
  put('review.json',{ ...review, media: invalid })
  const bad = await run(['reviews','push','.',strict], { env, code: 1 })
  assert.equal(bad.summary.failed,invalid.length)
  assert.match(bad.error, /major brand/)
  assert.match(bad.error, /faststart/)
  assert.match(bad.error, /yuv420p/)
  assert.equal(uploads.length,0)
})
