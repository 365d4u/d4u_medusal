const assert = require('node:assert/strict')
const { test } = require('node:test')
const { spawn } = require('node:child_process')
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
      cwd: dir, env: { ...process.env, HOME: dir, USERPROFILE: dir, D4U_API_URL: '', D4U_TOKEN: '', ...env },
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
      const item = uploads[Number(path.pathname.split('/').pop())]
      assert.equal(req.headers['content-type'], item.content_type)
      assert.equal(raw.length, item.content_length)
      item.content = raw
      return send({})
    }
    const body = raw.length ? JSON.parse(raw) : undefined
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
    if (state.error) return send({ message: 'Access denied', permission: 'products' }, state.error)
    switch (action) {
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

test('upload uses optional WebP optimization when available and recomputes hashes after edits', async t => {
  const { put, run } = workspace(t)
  const { env, uploads } = await mock(t)
  let sharp
  try { sharp = require('sharp') } catch {}
  const bytes = sharp
    ? await sharp({ create: { width: 3200, height: 1300, channels: 3, background: 'red' } }).png().toBuffer()
    : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  put('image.png', bytes)
  put('product.json', { ...sample, images: ['image.png'] })
  await run(['catalog','push','.'], { env })
  if (sharp) {
    assert.equal(uploads[0].content_type, 'image/webp')
    assert.equal((await sharp(uploads[0].content).metadata()).width, 2048)
    assert.ok(uploads[0].content.length < bytes.length)
  } else assert.deepEqual(uploads[0].content, bytes)
  put('image.png', Buffer.concat([bytes, Buffer.alloc(8)]))
  await run(['catalog','push','.'], { env })
  assert.equal(uploads.length, 2)
})

test('bundled CLI runs without sharp and interactive confirmation defaults to no', async t => {
  const { dir, put, run } = workspace(t)
  const { uploads, calls, env } = await mock(t)
  const bin = join(dir, 'standalone.cjs')
  fs.copyFileSync(binary, bin)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  put('image.png', png)
  put('product.json', { ...sample, images: ['image.png'] })
  await run(['catalog','push','.'], { env, bin })
  assert.deepEqual(uploads[0].content, png)
  const args = ['catalog','publish',sample.handle]
  assert.equal((await run(args, { env, bin, tty: 'n' })).cancelled, true)
  assert.ok(!calls.some(c => c.action === 'products/publish'))
  assert.equal((await run(args, { env, bin, tty: 'y' })).published.length, 1)
})
