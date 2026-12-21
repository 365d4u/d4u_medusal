const assert = require('node:assert/strict')
const { test } = require('node:test')
const { spawn, spawnSync, execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const sharp = require('sharp')
const http = require('node:http')
const { once } = require('node:events')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const fs = require('node:fs')

const binary = join(__dirname, '../dist/bin.js')
const sample = require('../examples/custom-pendant/product.json')
const token = 'test-iam-session'.repeat(2)
const secret = 'poll-secret-private'
const user = { user_id: 'user_1', open_id: 'open_1', name: 'Lin', department_names: ['Ops'],
  is_super_admin: false, permissions: ['products','orders'], cli_domains: ['catalog'] }
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
function workspace(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'd4u-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  function put(path, data) {
    fs.writeFileSync(join(dir, path), Buffer.isBuffer(data) ? data : JSON.stringify(data))
  }
  const read = path => JSON.parse(fs.readFileSync(join(dir, path), 'utf8'))
  async function run(args, { code = 0, env, bin = binary, tty, human } = {}) {
    const shim = join(dir, 'tty.cjs')
    if (tty) fs.writeFileSync(shim, 'process.stdin.isTTY = process.stdout.isTTY = true')
    const child = spawn(process.execPath, [...(tty ? ['--require', shim] : []), bin, ...args, ...(human ? [] : ['--json'])], {
      cwd: dir, env: { ...process.env, HOME: dir, USERPROFILE: dir, D4U_API_URL: '', D4U_TOKEN: '',
        D4U_FFMPEG_PATH: '__MISSING__', ...env },
    })
    let out = '', err = ''
    child.stdout.on('data', data => out += data)
    child.stderr.on('data', data => {
      err += data
      if (tty && err.includes('[y/N]') && !child.stdin.writableEnded) child.stdin.end(tty + '\n')
    })
    if (!tty) child.stdin.end()
    const [exit] = await once(child, 'exit')
    assert.equal(exit, code, out + err)
    assert.ok(!(out + err).includes(token) && !(out + err).includes(secret))
    if (args.includes('--no-open')) assert.match(err, /auth\/staff\/iam\/start\?client=cli&cli_tx=fixture/)
    if (tty) assert.match(err, /Publish 1 product\(s\) to live store\? \[y\/N\]/)
    return human ? out : JSON.parse(out)
  }
  return { dir, read, put, run }
}

test('default API, URL-only config with mode 0600, env overrides and safe API URLs', async t => {
  const { dir, read, run } = workspace(t)
  assert.equal((await run(['config','show'])).url, 'https://madmin.365d4u.com')
  assert.match((await run(['whoami'], { code: 1 })).error, /d4u login/)
  const config = ['config','set','--url']
  assert.match((await run([...config, 'http://public.example'], { code: 1 })).error, /HTTPS/)
  await run([...config, 'https://api.example/'])
  const path = '.d4u/config.json'
  assert.equal(fs.statSync(join(dir, path)).mode & 0o777, 0o600)
  assert.deepEqual(read(path), { url: 'https://api.example' })
  assert.equal((await run(['config','show'])).url, 'https://api.example')
  assert.equal((await run(['config','show'], { env: { D4U_API_URL: 'https://api2.example' } })).url, 'https://api2.example')
  assert.match((await run(['catalog','publish','one','--dry-run'], { code: 1 })).error, /Unsupported flag/)
})

test('offline validation checks files, magic bytes, size, duplicate content and duplicate handles', async t => {
  const { dir, put, run } = workspace(t)
  const data = { ...sample, images: ['photo.gif'], video: 'show.mp4', catalog_cover_video: 'clip.mp4' }
  const validate = ['catalog','validate','.','--offline']
  put('product.json', data)
  assert.match((await run(validate, { code: 1 })).error, /photo.gif/)
  put('photo.gif', Buffer.from('not gif'))
  assert.match((await run(validate, { code: 1 })).error, /format/)
  fs.truncateSync(join(dir, 'photo.gif'), 10 * 1024 * 1024 + 1)
  assert.match((await run(validate, { code: 1 })).error, /10 MiB/)
  put('photo.gif', gif)
  put('show.mp4', Buffer.from('....ftypisom'))
  put('clip.mp4', Buffer.from('....ftypisom'))
  assert.match((await run(validate, { code: 1 })).error, /identical/)
  put('clip.mp4', Buffer.from('....ftypmp42'))
  assert.equal((await run(validate)).products[0].local_files, 3)
  fs.unlinkSync(join(dir, 'product.json'))
  for (const child of ['first','second']) {
    fs.mkdirSync(join(dir, child))
    put(child + '/product.json', sample)
  }
  assert.match((await run(validate, { code: 1 })).error, /Duplicate handle/)
})

async function mock(t) {
  const products = new Map(), calls = [], uploads = [], state = { failOnce: false }
  const server = http.createServer(async (req, res) => {
    const path = new URL(req.url, base)
    const bytes = []
    for await (const block of req) bytes.push(block)
    const raw = Buffer.concat(bytes)
    function send(body, status = 200) {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'PUT') {
      assert.ok(!req.headers.authorization)
      assert.equal(req.headers['x-d4u-cli-version'], undefined)
      const item = uploads[Number(path.pathname.split('/').pop())]
      assert.equal(req.headers['content-type'], item.content_type)
      assert.equal(raw.length, item.content_length)
      item.content = raw
      return send({})
    }
    const body = raw.length ? JSON.parse(raw) : undefined
    assert.equal(req.headers['x-d4u-cli-version'], '0.4.0')
    assert.equal(req.headers['user-agent'], 'd4u-cli/0.4.0')
    const action = path.pathname.replace('/admin/catalog-cli/', '').replace('/auth/staff/iam/cli/', '')
    calls.push({ action, body })
    if (action === 'start' || action === 'poll') {
      assert.equal(req.method, 'POST')
      assert.equal(req.headers.authorization, undefined)
      if (action === 'start') return send({ poll_id: 'fixture', poll_secret: secret, expires_in: 300,
        authorize_url: state.link || base + '/auth/staff/iam/start?client=cli&cli_tx=fixture' })
      assert.deepEqual(body, { poll_id: 'fixture', poll_secret: secret })
      if (state.pending) { state.pending = false; return send({ status: 'pending' }) }
      if (state.failure) return send({ status: 'failed', message: 'Login denied' })
      return send({ status: 'approved', access_token: token, expires_at: new Date(Date.now()+3600000).toISOString(), user })
    }
    assert.equal(req.headers.authorization, 'Bearer ' + token)
    if (state.minVersion) res.setHeader('X-D4U-CLI-Min-Version', state.minVersion)
    if (state.upgrade?.action === action) return send(state.upgrade.body, state.upgrade.status)
    if (state.denied) return send({ message: 'Forbidden' }, 403)
    if (state.error) return send({ message: 'Access denied', permission: 'products' }, state.error)
    const [domain, operation] = action.split('/')
    if (['reviews', 'daily'].includes(domain) && operation !== 'media') {
      const field = domain === 'reviews' ? 'reviews' : 'items'
      if (operation === 'list') return send({ [field]: [], filters: Object.fromEntries(path.searchParams) })
      if (operation === 'upsert') {
        assert.ok(!body.status)
        const item = { source_id: body.source_id, source_platform: body.source_platform,
          ...(domain === 'reviews' ? { id: 'rev-' + body.source_id, status: 'pending' } : { status: 'draft' }) }
        products.set(item.id || item.source_id, item)
        return send(item)
      }
      if (operation === 'status') {
        const ids = path.searchParams.get('ids').split(',')
        assert.ok(ids.length <= 30)
        return send({ [field]: ids.map(id => products.get(id)).filter(Boolean), missing: ids.filter(id => !products.has(id)) })
      }
      assert.equal(body.confirm, true)
      const result = operation === 'moderate' ? 'updated' : operation === 'publish' ? 'published' : 'unpublished'
      return send({ [result]: body.ids.map(id => products.get(id)), failed: [] })
    }
    switch (action.replace(/^(reviews|daily)\//, '')) {
      case 'logout': return send({ logged_out: true })
      case 'whoami': return send({ ...user, environment: 'test', storefront_origin: 'https://www.365d4u.com' })
      case 'taxonomy': return send({ categories: [{ handle: 'high-custom' }, { handle: 'rings' }] })
      case 'media/prepare': {
        const n = uploads.push(body) - 1
        return send({ upload_url: base + '/r2/' + n, headers: { 'Content-Type': body.content_type }, upload_ticket: String(n) })
      }
      case 'media/complete': {
        const upload = uploads[body.upload_ticket]
        assert.ok(upload.content)
        assert.equal(upload.kind, body.kind)
        if (state.failOnce && upload.kind === 'video') {
          state.failOnce = false
          return send({ message: 'temporary failure' }, 502)
        }
        return send({ url: 'https://img.3654u.top/test_c365/medusa/' + body.upload_ticket + '-' + upload.filename })
      }
      case 'products/upsert': {
        assert.ok(!body.status || body.status === 'draft')
        const { handle, title, mode, deposit_cents } = body
        const item = {
          product_id: 'prod_' + handle, title, handle, mode, deposit_cents, price_usd: body.variants?.[0]?.price_usd ?? null,
          status: body.status ?? products.get(handle)?.status ?? 'draft', image_count: body.images.length,
          has_detail_video: !!body.video, has_cover_video: !!body.catalog_cover_video,
          admin_url: 'https://madmin.365d4u.com/products?product_id=prod_' + handle,
          storefront_url: 'https://www.365d4u.com/product/' + handle,
        }
        products.set(handle, item)
        return send(item)
      }
      case 'products/status': return send({ products: path.searchParams.get('handles').split(',').map(h => products.get(h)).filter(Boolean) })
      case 'products/publish':
        assert.equal(body.confirm, true)
        return send({ published: body.handles.map(h => Object.assign(products.get(h), { status: 'published' })), failed: [] })
      default: return send({ message: 'unexpected request' }, 404)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  t.after(() => server.close())
  return { base, state, calls, products, uploads, env: { D4U_API_URL: base, D4U_TOKEN: token } }
}

test('mock HTTP IAM login, whoami, resumable direct PUT, batch drafts, non-TTY approval, status and logout', async t => {
  const { dir, run, put, read } = workspace(t)
  const { base, calls, uploads, state } = await mock(t)
  state.pending = true
  const login = await run(['login','--url',base,'--no-open'])
  assert.deepEqual(login.user, user)
  const credentials = '.d4u/credentials.json'
  assert.equal(fs.statSync(join(dir, credentials)).mode & 0o777, 0o600)
  assert.equal(read(credentials).access_token, token)
  assert.equal(read(credentials).url, base)
  assert.equal(calls.filter(c => c.action === 'poll').length, 2)
  assert.equal((await run(['whoami'])).name, 'Lin')
  assert.match(await run(['whoami'], { human: true }), /Lin[\s\S]+Ops[\s\S]+catalog[\s\S]+products/)
  assert.match((await run(['whoami'], { code: 1, env: { D4U_API_URL: 'https://other.example' } })).error, /d4u login/)
  assert.ok((await run(['catalog','taxonomy'])).categories.length)
  fs.mkdirSync(join(dir, 'quote'))
  fs.mkdirSync(join(dir, 'ring'))
  put('ring/product.json', require('../examples/standard-ring/product.json'))
  const quote = { ...sample, images: ['main.gif',sample.images[0]], thumbnail: 'main.gif', video: 'detail.mp4' }
  put('quote/product.json', { ...quote, categories: ['missing'] })
  put('quote/main.gif', gif)
  put('quote/detail.mp4', Buffer.from('....ftypisom'))
  assert.match((await run(['catalog','validate','.'], { code: 1 })).error, /Unknown category/)
  put('quote/product.json', quote)
  assert.equal((await run(['catalog','validate','.'])).products.length, 2)
  assert.equal((await run(['catalog','push','.','--dry-run'])).dry_run, true)
  assert.equal(uploads.length, 0)
  const batch = '.d4u-last-push.json'
  assert.ok(!fs.existsSync(join(dir, batch)))
  state.failOnce = true
  const partial = await run(['catalog','push','quote','--concurrency','1'], { code: 1 })
  assert.equal(partial.failed.length, 1)
  assert.deepEqual(read(batch).handles, [])
  assert.equal(Object.keys(read('quote/.d4u-upload-cache.json')[base]).length, 1)
  const result = await run(['catalog','push','.'])
  assert.equal(result.products.length, 2)
  assert.equal(result.products[0].status, 'draft')
  assert.deepEqual(read(batch).handles, [sample.handle,'aurora-gold-ring'])
  assert.equal(uploads.length, 3)
  assert.deepEqual(uploads[0].content, gif)
  const sent = calls.find(c => c.action === 'products/upsert').body
  assert.equal(sent.thumbnail, sent.images[0])
  assert.match(sent.video, /^https:.*\.mp4$/)
  assert.equal(sent.images[1], sample.images[0])
  assert.match(await run(['catalog','push','.'], { human: true }), /d4u catalog publish --from .d4u-last-push.json --yes/)
  assert.equal(uploads.length, 3)
  const publish = ['catalog','publish','--from',batch]
  const preview = await run(publish, { code: 2 })
  assert.equal(preview.products.length, 2)
  assert.equal(preview.confirmation_required, true)
  assert.match(preview.message, /--yes/)
  assert.equal(calls.filter(c => c.action === 'products/publish').length, 0)
  const live = await run([...publish,'--yes'])
  assert.equal(live.published.length, 2)
  assert.match(live.published[0].storefront_url, /www\.365d4u\.com\/product\//)
  assert.equal((await run(['catalog','status','--from',batch])).products[0].status, 'published')
  assert.equal((await run(['catalog','status',sample.handle])).products[0].status, 'published')
  assert.deepEqual((await run(['catalog','publish','unknown','--yes'], { code: 1 })).missing, ['unknown'])
  assert.equal(calls.filter(c => c.action === 'products/publish').length, 1)
  assert.equal((await run(['logout'])).logged_out, true)
  assert.equal(calls.at(-1).action, 'logout')
  assert.equal(fs.existsSync(join(dir, credentials)), false)
  assert.match((await run(['whoami'], { code: 1 })).error, /d4u login/)
})

test('failed login, unsafe browser redirect, live permission denial and revoked session guidance', async t => {
  const { run, dir } = workspace(t)
  const { base, state, env } = await mock(t)
  state.link = 'https://other.example/auth/staff/iam/start?client=cli&cli_tx=fixture'
  assert.match((await run(['login','--url',base], { code: 1 })).error, /Invalid IAM/)
  state.link = ''
  state.failure = true
  assert.match((await run(['login','--no-open'], { code: 1, env })).error, /Login denied/)
  assert.equal(fs.existsSync(join(dir,'.d4u/credentials.json')), false)
  state.failure = false
  await run(['config','set','--url',base])
  await run(['login','--no-open'])
  state.error = 403
  assert.match((await run(['catalog','taxonomy'], { code: 1 })).error, /403.*products/)
  state.error = 401
  assert.match((await run(['whoami'], { code: 1 })).error, /401.*d4u login/)
  assert.match((await run(['logout'], { code: 1 })).error, /401.*d4u login/)
  assert.equal(fs.existsSync(join(dir,'.d4u/credentials.json')), false)
})

test('upload forces 2048px WebP, isolates legacy cache keys and recomputes hashes after edits', async t => {
  const { put, run } = workspace(t)
  const { env, uploads, base } = await mock(t)
  const bytes = await sharp({ create: { width: 3200, height: 1300, channels: 3, background: 'red' } }).png().toBuffer()
  const hash = createHash('sha256').update(bytes).digest('hex')
  put('.d4u-upload-cache.json', { [base]: { [hash]: sample.images[0] } })
  put('image.png', bytes)
  put('product.json', { ...sample, images: ['image.png'] })
  const result = await run(['catalog','push','.'], { env })
  assert.equal(uploads[0].content_type, 'image/webp')
  assert.equal((await sharp(uploads[0].content).metadata()).width, 2048)
  assert.ok(uploads[0].content.length < bytes.length)
  assert.deepEqual(result.media, [{ handle: sample.handle, name: 'image.png', before_bytes: bytes.length,
    after_bytes: uploads[0].content.length, content_type: 'image/webp', action: 'compressed', cached: false }])
  assert.match(await run(['catalog','push','.'], { env, human: true }), /image.png: .* -> .*image\/webp, compressed, cached/)
  put('image.png', Buffer.concat([bytes, Buffer.alloc(8)]))
  await run(['catalog','push','.'], { env })
  assert.equal(uploads.length, 2)
})

test('standalone CLI blocks validation and upload without sharp, interactive confirmation defaults to no', async t => {
  const { dir, put, run } = workspace(t)
  const { uploads, calls, env } = await mock(t)
  const bin = join(dir, 'standalone.cjs')
  fs.copyFileSync(binary, bin)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  put('image.png', png)
  put('product.json', { ...sample, images: ['image.png'] })
  for (const args of [['validate','.','--offline'], ['push','.','--dry-run'], ['push','.']]) {
    const result = await run(['catalog',...args], { env, bin, code: 1 })
    assert.deepEqual(result.media_tools, { sharp: false, ffmpeg: false })
    assert.match(result.error, /sharp.*upgrade --force/)
  }
  assert.equal(uploads.length, 0)
  await run(['catalog','push','.'], { env })
  const args = ['catalog','publish',sample.handle]
  assert.equal((await run(args, { env, bin, tty: 'n' })).cancelled, true)
  assert.ok(!calls.some(c => c.action === 'products/publish'))
  assert.equal((await run(args, { env, bin, tty: 'y' })).published.length, 1)
})

const validate = ['catalog','validate','.','--offline']
const push = ['catalog','push','.']
const MiB = 1024 ** 2

test('large PNGs compress before the 10 MiB check, GIF and smaller originals keep their bytes, corrupt inputs fail', async t => {
  const { put, run, read, dir } = workspace(t)
  const { uploads, env, base } = await mock(t)
  const large = await sharp({ create: { width: 2000, height: 1900, channels: 3, background: 'red' } })
    .png({ compressionLevel: 0 }).toBuffer()
  assert.ok(large.length > 10 * MiB)
  const small = await sharp({ create: { width: 5, height: 5, channels: 3, background: 'red' } }).webp({ lossless: true }).toBuffer()
  put('large.png', large)
  put('small.webp', small)
  put('motion.gif', gif)
  put('product.json', { ...sample, images: ['large.png', 'small.webp', 'motion.gif'] })
  const result = await run(push, { env })
  const contents = name => uploads.find(u => u.filename === name).content
  assert.equal((await sharp(contents('large.webp')).metadata()).width, 2000)
  assert.ok(contents('large.webp').length < 10 * MiB)
  assert.deepEqual(contents('small.webp'), small)
  assert.deepEqual(contents('motion.gif'), gif)
  assert.equal(result.media.length, 3)
  const keys = Object.keys(read('.d4u-upload-cache.json')[base])
  assert.equal(keys.filter(key => key.startsWith('catalog:image:v3:2048:q82:')).length, 2)
  assert.ok(keys.some(key => key.startsWith('catalog:raw:')))
  put('large.png', large.subarray(0, 10))
  assert.match((await run(push, { env, code: 1 })).failed[0].message, /sharp.*large.png/)
  assert.equal(uploads.length, 3)
  fs.truncateSync(join(dir, 'large.png'), 50 * MiB + 1)
  assert.match((await run(validate, { code: 1 })).error, /50 MiB/)
})

test('missing ffmpeg allows only MP4 up to the exact slot limits and explains passthrough or installation', async t => {
  const { dir, put, run } = workspace(t)
  const { uploads, env } = await mock(t)
  for (const [slot, max] of [['catalog_cover_video', 8], ['video', 20]]) {
    put('product.json', { ...sample, [slot]: 'clip.mov' })
    put('clip.mov', Buffer.from('....ftypqt  '))
    const missing = await run(validate, { code: 1 })
    assert.deepEqual(missing.media_tools, { sharp: true, ffmpeg: false })
    assert.match(missing.error, /brew install ffmpeg.*winget install Gyan.FFmpeg/)
    put('product.json', { ...sample, [slot]: 'clip.mp4' })
    put('clip.mp4', Buffer.from('....ftypisom'))
    const resize = n => fs.truncateSync(join(dir, 'clip.mp4'), n)
    resize(300 * MiB + 1)
    assert.match((await run(validate, { code: 1 })).error, /300 MiB/)
    resize(max * MiB + 1)
    assert.match((await run(validate, { code: 1 })).error, new RegExp('ffmpeg.*' + max + ' MiB'))
    assert.match((await run(push, { code: 1, env })).error, /ffmpeg required/)
    resize(max * MiB)
    assert.equal((await run(validate)).valid, true)
    const [file] = (await run(push, { env })).media
    assert.equal(file.before_bytes, max * MiB)
    assert.equal(file.after_bytes, max * MiB)
    assert.match(file.action, /passthrough, no ffmpeg/)
    assert.match(await run(push, { env, human: true }), /MP4 passthrough, no ffmpeg/)
  }
  assert.equal(uploads.length, 2)
})

test('426, error codes and server minimum headers override the cache, including mid-batch failures', async t => {
  const { dir, put, run } = workspace(t)
  const { state, env, calls } = await mock(t)
  const path = '.d4u/update-check.json'
  fs.mkdirSync(join(dir, '.d4u'))
  put('product.json', sample)
  for (const [action, status, body] of [
    ['whoami', 426, { min_version: '0.4.0', latest_version: '0.5.0' }],
    ['products/upsert', 400, { code: 'CLI_UPGRADE_REQUIRED', min_version: '0.4.0', latest_version: '0.5.0' }],
  ]) {
    put(path, { checked_at: Date.now(), min_version: '0.4.0' })
    state.upgrade = { action, status, body }
    const result = await run(action === 'whoami' ? ['whoami'] : push, { env, code: 42 })
    assert.equal(result.code, 'CLI_UPGRADE_REQUIRED')
    assert.equal(result.current_version, '0.4.0')
    assert.equal(result.min_version, '0.4.0')
    assert.equal(result.latest_version, '0.5.0')
    assert.equal(result.upgrade_command, 'd4u upgrade')
    assert.ok(!fs.existsSync(join(dir, path)))
  }
  const images = ['a.gif','b.gif','c.gif','d.gif']
  for (const name of images) put(name, Buffer.concat([gif, Buffer.from(name)]))
  put('product.json', { ...sample, images })
  state.upgrade = { action: 'media/prepare', status: 426, body: { min_version: '0.5.0' } }
  assert.equal((await run([...push, '--concurrency', '2'], { env, code: 42 })).min_version, '0.5.0')
  assert.ok(calls.filter(c => c.action === 'media/prepare').length <= 2)
  state.minVersion = '0.6.0'
  assert.equal((await run(['whoami'], { env, code: 42 })).min_version, '0.6.0')
  put(path, { checked_at: Date.now(), min_version: '0.6.0' })
  assert.equal((await run(['logout'], { env })).logged_out, true)
  assert.equal(calls.at(-1).action, 'logout')
})

// A deterministic encoder exercises negative paths and no-growth decisions without a system codec.
test('video profiles, raw/slot cache isolation, duplicate outputs, encoding failures and cleanup', async t => {
  const { put, run, dir, read } = workspace(t)
  const { uploads, calls, env, base } = await mock(t)
  const temp = join(dir, 'temp dir')
  fs.mkdirSync(temp)
  const fake = join(dir, 'mock ffmpeg')
  fs.writeFileSync(fake, [
    '#!/usr/bin/env node',
    'const args = process.argv.slice(2), fs = require("node:fs")',
    'if (args[0] === "-version") process.exit(0)',
    'if (process.env.FAIL) process.exit(1)',
    'const out = args.at(-1)',
    'fs.appendFileSync("args.log", JSON.stringify(args) + "\\n")',
    'fs.writeFileSync(out, "....ftypisom" + "x".repeat(100))',
    'if (process.env.OVERSIZE) fs.truncateSync(out, 50 * 1024 ** 2 + 1)',
    'if (process.env.GROW) fs.truncateSync(out, 9 * 1024 ** 2)',
  ].join('\n'), { mode: 0o755 })
  const engine = { ...env, D4U_FFMPEG_PATH: fake, TMPDIR: temp, TEMP: temp, TMP: temp }
  const original = Buffer.from('....ftypisom')
  put('one.mp4', original)
  put('product.json', { ...sample, catalog_cover_video: 'one.mp4' })
  await run(push, { env })
  assert.deepEqual((await run(validate, { env: engine })).media_tools, { sharp: true, ffmpeg: true })
  assert.equal((await run(push, { env: engine })).media[0].action, 'kept smaller MP4')
  assert.deepEqual(uploads.at(-1).content, original)
  put('product.json', { ...sample, video: 'one.mp4' })
  await run(push, { env: engine })
  await run(push, { env: engine })
  assert.equal(uploads.length, 3)
  const keys = Object.keys(read('.d4u-upload-cache.json')[base])
  for (const spec of ['raw:', 'video:v3:cover:720p', 'video:v3:detail:1080p'])
    assert.ok(keys.some(k => k.startsWith('catalog:' + spec)))
  const args = fs.readFileSync(join(dir, 'args.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  for (const [index, edge, crf, audio] of [[0, '720', '26', '96k'], [1, '1080', '24', '128k']]) {
    const flags = args[index]
    for (const [flag, value] of Object.entries({ '-crf': crf, '-b:a': audio, '-pix_fmt': 'yuv420p', '-preset': 'medium',
      '-c:a': 'aac', '-c:v': 'libx264', '-movflags': '+faststart' }))
      assert.equal(flags[flags.lastIndexOf(flag) + 1], value)
    assert.ok(flags[flags.indexOf('-vf') + 1].includes(edge))
  }
  put('two.mov', original)
  put('product.json', { ...sample, catalog_cover_video: 'two.mov', video: 'one.mp4' })
  assert.match((await run(validate, { env: engine, code: 1 })).error, /identical/)
  put('two.mov', Buffer.from('....ftypqt  '))
  put('product.json', { ...sample, catalog_cover_video: 'two.mov' })
  for (const [flag, pattern] of [['FAIL', /ffmpeg failed/], ['OVERSIZE', /50 MiB/]]) {
    assert.match((await run(push, { env: { ...engine, [flag]: '1' }, code: 1 })).failed[0].message, pattern)
    assert.deepEqual(fs.readdirSync(temp), [])
    assert.equal(uploads.length, 3)
  }
  const result = await run(push, { env: engine })
  assert.equal(result.media[0].action, 'transcoded 720p')
  assert.equal(uploads.at(-1).filename, 'two.mp4')
  assert.equal(uploads.at(-1).content_type, 'video/mp4')
  put('three.mov', Buffer.from('....ftypisom!'))
  put('product.json', { ...sample, catalog_cover_video: 'two.mov', video: 'three.mov' })
  assert.match((await run(push, { env: engine, code: 1 })).failed[0].message, /identical/)
  assert.equal(uploads.length, 4)
  assert.equal(calls.at(-1).action, 'taxonomy')
  assert.deepEqual(fs.readdirSync(temp), [])
  put('product.json', { ...sample, catalog_cover_video: 'two.mov', video: 'one.mp4' })
  assert.match((await run(push, { env: engine, code: 1 })).failed[0].message, /identical/)
  put('product.json', { ...sample, catalog_cover_video: 'one.mp4' })
  fs.truncateSync(join(dir,'one.mp4'), 8 * MiB + 1)
  const [larger] = (await run(push, { env: { ...engine, GROW: '1' } })).media
  assert.equal(larger.action, 'transcoded 720p')
  assert.equal(larger.after_bytes, 9 * MiB)
})

if (['ffmpeg', 'ffprobe'].every(name => spawnSync(name, ['-version']).status === 0))
test('real ffmpeg produces faststart H.264 in both orientations, with optional AAC, and detects remuxed inputs', async t => {
  const { put, dir, run } = workspace(t)
  const { uploads, env } = await mock(t)
  env.D4U_FFMPEG_PATH = 'ffmpeg'
  const encode = (...args) => execFileSync('ffmpeg', ['-nostdin','-v','error',...args], { cwd: dir })
  encode('-f','lavfi','-i','color=red:s=1280x800:r=5','-t','0.4','-c:v','libx264','cover.mov')
  encode('-f','lavfi','-i','color=blue:s=1200x1400:r=5','-f','lavfi','-i','sine=frequency=440',
    '-t','0.4','-c:v','libx264','-c:a','aac','detail.mov')
  put('product.json', { ...sample, catalog_cover_video: 'cover.mov', video: 'detail.mov' })
  const report = await run(push, { env })
  assert.deepEqual(report.media.map(m => m.action).sort(), ['transcoded 1080p','transcoded 720p'])
  for (const file of uploads) {
    const { content, filename } = file
    const cover = filename === 'cover.mp4'
    assert.ok(content.indexOf('moov') > 0 && content.indexOf('moov') < content.indexOf('mdat'))
    const { streams: [video, audio] } = JSON.parse(execFileSync('ffprobe',
      ['-v','error','-show_streams','-of','json','pipe:0'], { input: content }))
    assert.equal(video.codec_name, 'h264')
    assert.equal(video.pix_fmt, 'yuv420p')
    assert.equal(Math.min(video.width, video.height), cover ? 720 : 1080)
    assert.equal(video.width % 2 + video.height % 2, 0)
    assert.equal(audio?.codec_name, cover ? undefined : 'aac')
  }
  encode('-i','cover.mov','-c','copy','same.mp4')
  put('product.json', { ...sample, catalog_cover_video: 'cover.mov', video: 'same.mp4' })
  assert.match((await run(push, { env, code: 1 })).failed[0].message, /identical/)
  assert.equal(uploads.length, 2)
})

const review = { source_id: 'rec-1', reviewer_name: 'Example', rating: 5, content: 'Fixture', source_platform: ' Instagram ' }
const daily = { source_id: 'job-1', product_code: 'Order #A', completed_at: '2026-12-21T10:00:00+08:00', media: ['photo.gif'] }

for (const domain of ['daily','reviews']) test(domain + ' validation, dry-run, batch status, list, preview and confirmation', async t => {
  const { dir, run, put, read } = workspace(t)
  const { base, calls, uploads, env, state } = await mock(t)
  const isReview = domain === 'reviews'
  const name = isReview ? 'review.json' : 'daily.json'
  const data = isReview ? { ...review, media: daily.media, reviewer_email: 'test@example.org' } : daily
  const field = isReview ? 'reviews' : 'items'
  const batch = '.d4u-last-' + domain + '-push.json'
  put(name, data)
  put('photo.gif', gif)
  const validate = [domain,'validate',name,'--offline']
  assert.equal((await run(validate)).valid, true)
  assert.equal((await run([domain,'push','.','--dry-run']))[field][0].local_files, 1)
  assert.equal(calls.length, 0)
  assert.ok(!fs.existsSync(join(dir, batch)))
  put(name, { ...data, status: 'approved' })
  assert.equal((await run(validate, { code: 1 })).valid, false)
  put(name, data)
  const pushed = await run([domain,'push','.','--concurrency','2'], { env })
  assert.equal(pushed[field][0].status, isReview ? 'pending' : 'draft')
  assert.equal(pushed.before_bytes, gif.length)
  assert.equal(pushed.after_bytes, gif.length)
  assert.deepEqual(uploads[0].content, gif)
  assert.ok(calls.some(c => c.action === domain + '/media/complete'))
  assert.ok(!JSON.stringify(pushed).includes('test@example.org'))
  const id = isReview ? 'rev-rec-1' : 'job-1'
  assert.deepEqual(read(batch), { domain, api_url: base, ids: [id] })
  const status = await run([domain,'status','--from',batch], { env })
  assert.equal(status[field][0].source_id, data.source_id)
  const filters = { status: isReview ? 'pending' : 'draft', q: 'A B', limit: '7' }
  assert.deepEqual((await run([domain,'list','--status',filters.status,'--q','A B','--limit','7'], { env })).filters, filters)
  const actions = isReview ? ['approve','hide','trash'] : ['publish','unpublish']
  for (const action of actions) {
    const command = [domain,action,'--from',batch]
    const count = calls.length
    const preview = await run(command, { env, code: 2 })
    assert.equal(preview.confirmation_required, true)
    assert.equal(preview[field][0].source_id, data.source_id)
    assert.equal(calls.length, count + 1)
    assert.deepEqual((await run([...command,'--yes'], { env })).failed, [])
    assert.equal(calls.at(-1).action, domain + '/' + (isReview ? 'moderate' : action))
    assert.deepEqual(calls.at(-1).body, { ids: [id], confirm: true,
      ...(isReview && { status: { approve:'approved', hide:'spam', trash:'trash' }[action] }) })
  }
  const missing = Array.from({ length: 31 }, (_, i) => 'absent' + i)
  assert.deepEqual((await run([domain,actions[0],id,...missing,'--yes'], { env, code: 1 })).missing, missing)
  assert.equal(calls.at(-1).action, domain + '/status')
  put(batch, { api_url: 'https://other.example', ids: [id] })
  assert.match((await run([domain,'status','--from',batch], { env, code: 1 })).error, /environment/)
  state.denied = true
  assert.match((await run([domain,'list'], { env, code: 1 })).error, isReview ? /reviews\)/ : /products or store-settings/)
})

test('review source flag fills a batch default, respecting explicit sources and rejecting invalid platforms', async t => {
  const { dir, run, put } = workspace(t)
  const { calls, env } = await mock(t)
  for (const name of ['a','b']) fs.mkdirSync(join(dir, name))
  put('a/review.json', review)
  put('b/review.json', { ...review, source_id: 'rec-2', source_platform: undefined })
  const command = ['reviews','push','.','--source-platform']
  assert.equal((await run([...command, 'bogus'], { env, code: 1 })).valid, false)
  assert.equal(calls.length, 0)
  const response = await run([...command, ' WhatsApp '], { env })
  assert.deepEqual(response.reviews.map(item => item.source_platform), ['instagram','whatsapp'])
})

test('real sharp and ffmpeg apply distinct content profiles to the same files and cache only within a domain', async t => {
  const { dir, run, put, read } = workspace(t)
  const { uploads, env, base } = await mock(t)
  env.D4U_FFMPEG_PATH = 'ffmpeg'
  await sharp({ create: { width: 2600, height: 1300, channels: 3, background: 'blue' } }).png().toFile(join(dir,'photo.png'))
  execFileSync('ffmpeg', ['-nostdin','-v','error','-f','lavfi','-i','color=blue:s=1920x1200:r=5',
    '-f','lavfi','-i','sine=frequency=440','-t','0.5','-c:v','libx264','-c:a','aac','show.mov'], { cwd: dir })
  for (const [domain, data, name, edge, height] of [['reviews',review,'review.json',1600,720],['daily',daily,'daily.json',2048,1080]]) {
    put(name, { ...data, media: ['photo.png','show.mov'] })
    const result = await run([domain,'push','.','--concurrency','1'], { env })
    assert.equal(result.media.length, 2)
    const meta = await sharp(uploads.at(-2).content).metadata()
    assert.equal(meta.format, 'webp')
    assert.equal(meta.width, edge)
    const mp4 = uploads.at(-1).content
    assert.ok(mp4.indexOf('moov') < mp4.indexOf('mdat'))
    put('encoded.mp4', mp4)
    const { streams } = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_streams','-of','json','encoded.mp4'], { cwd: dir }))
    assert.equal(streams[0].codec_name, 'h264')
    assert.equal(streams[0].pix_fmt, 'yuv420p')
    assert.equal(streams[0].height, height)
    assert.equal(streams[1].codec_name, 'aac')
    assert.match(await run([domain,'push','.'], { env, human: true }), /Media: \d+ -> \d+ bytes/)
    assert.equal(Object.keys(read('.d4u-upload-cache.json')[base]).filter(k => k.startsWith(domain + ':')).length, 2)
  }
  assert.equal(uploads.length, 4)
})

test('daily passthrough is capped at 20 MiB and reviews require ffmpeg even for small video', async t => {
  const { dir, run, put } = workspace(t)
  const { env, uploads } = await mock(t)
  put('video.mp4', Buffer.from('....ftypisom'))
  put('video.mov', Buffer.from('....ftypqt  '))
  put('daily.json', { ...daily, media: ['video.mov'] })
  const validate = ['daily','validate','.','--offline']
  assert.match((await run(validate, { code: 1 })).error, /ffmpeg required/)
  put('daily.json', { ...daily, media: ['video.mp4'] })
  await run(['daily','push','.'], { env })
  assert.deepEqual(uploads[0].content, Buffer.from('....ftypisom'))
  put('review.json', { ...review, media: ['video.mp4'] })
  assert.match((await run(['reviews','validate','.','--offline'], { code: 1 })).error, /ffmpeg required/)
  fs.truncateSync(join(dir,'video.mp4'), 20 * 1024 ** 2 + 1)
  assert.match((await run(validate, { code: 1 })).error, /20 MiB/)
})

test('review video retries once at 540p CRF 30 and blocks oversized results before PUT', async t => {
  const { dir, run, put } = workspace(t)
  const { env, uploads } = await mock(t)
  env.D4U_FFMPEG_PATH = join(dir,'ffmpeg')
  fs.writeFileSync(env.D4U_FFMPEG_PATH, [
    '#!/usr/bin/env node', 'if (process.argv.includes("-version")) process.exit(0)',
    'const fs = require("node:fs"), args = process.argv, file = args.at(-1)',
    'fs.appendFileSync("passes.log", args[args.indexOf("-crf")+1]+"\\n")',
    'fs.writeFileSync(file,"....ftypisom")',
    'if(process.env.TOO_BIG || !args[args.indexOf("-vf")+1].includes("540")) fs.truncateSync(file, 10485761)',
  ].join('\n'), { mode: 0o755 })
  put('video.mov', Buffer.from('....ftypqt  '))
  put('review.json', { ...review, media: ['video.mov'] })
  const command = ['reviews','push','.']
  const failed = await run(command, { env: { ...env, TOO_BIG: '1' }, code: 1 })
  assert.match(failed.failed[0].message, /10 MiB.*Trim/)
  assert.equal(uploads.length, 0)
  assert.match((await run(command, { env })).media[0].action, /540p/)
  assert.equal(fs.readFileSync(join(dir,'passes.log'),'utf8'), '26\n30\n26\n30\n')
})