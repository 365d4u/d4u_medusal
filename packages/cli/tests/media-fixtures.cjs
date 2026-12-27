const assert = require('node:assert/strict')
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
    assert.equal(req.headers['x-d4u-cli-version'], '0.11.0')
    assert.equal(req.headers['user-agent'], 'd4u-cli/0.11.0')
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
    if (action === 'reviews/policy') return send(body ? { ...body, revision: body.revision + 1 } : { revision: 3, require_approval: true, blocked_words: [] })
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

module.exports = { workspace, mock, binary, sample, gif, token, user }
