const test = require('node:test')
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { join } = require('node:path')
const fs = require('node:fs')
const { workspace, binary, token } = require('./media-fixtures.cjs')
const draft = require('../examples/landing-ig-pendants.json')
const file = 'landing.json'
const preview = { draft_id: 'draft_1', revision: 1, product_revision: 2, warnings: [], preview_url: 'https://example.org/preview' }
const issue = { code: 'BAD_LINK', path: 'blocks[0]', message: 'bad link', suggestion: 'replace it' }
const invalid = { valid: false, errors: [issue], warnings: [issue] }
const valid = { valid: true, errors: [], warnings: [issue] }
const missing = { handle: 'x', availability_status: 'not_found', unavailable_reason: 'Product not found' }

async function fixture(t) {
  const local = workspace(t)
  local.put(file, draft)
  const calls = []
  const state = { status: 200, body: {} }
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + token)
    assert.equal(req.headers['x-d4u-cli-version'], '0.11.0')
    assert.match(req.headers['x-d4u-cli-command'], /^(storefront config|catalog (list|get)|landing (schema|validate|preview|get|status|refresh|revoke))$/)
    const url = new URL(req.url, 'http://localhost')
    let raw = ''
    for await (const chunk of req) raw += chunk
    calls.push([req.method, url.pathname, Object.fromEntries(url.searchParams), raw ? JSON.parse(raw) : undefined])
    res.writeHead(state.status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(state.body))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const env = { D4U_API_URL: 'http://127.0.0.1:' + server.address().port, D4U_TOKEN: token }
  return { ...local, calls, state, env }
}

const query = { handles: 'x,a,x', q: '金 & silver', category_id: 'cat', category_handle: 'pendants',
  tag_ids: 'one,two', collection_id: 'co', new_arrivals: 'true', sort: 'price_desc', limit: '100', offset: '0' }
const flags = Object.entries(query).flatMap(([name,value]) =>
  ['--' + name.replaceAll('_','-'), ...(value === 'true' ? [] : [value])])
const list = { products: [missing, { handle: 'a', href: '/a' }, missing], count: 3, limit: 100, offset: 0, unavailable_items: [missing, missing] }
for (const [args,path,response,body,search = {}] of [
  [['storefront','config'], 'storefront/config', { site_key: 'www', components: [] }],
  [['catalog','list','--q','ring'], 'catalog/list', list, undefined, { q:'ring' }],
  [['catalog','get','ring'], 'catalog/products/ring', { product: list.products[1] }],
  [['catalog','list', ...flags], 'catalog/list', list, undefined, query],
  [['catalog','list','--ids','a,b'], 'catalog/list', list, undefined, { ids: 'a,b' }],
  [['catalog','get','金'], 'catalog/products/%E9%87%91', { product: list.products[1] }],
  [['landing','schema'], 'landing/schema', { schema_version: 1, schema: {}, components: [] }],
  [['landing','validate',file], 'landing/validate', valid, draft],
  [['landing','preview',file], 'landing/preview', preview, { draft }],
  [['landing','preview',file,'--draft-id','draft_1','--revision','1'], 'landing/preview', preview, { draft, draft_id: 'draft_1', revision: 1 }],
  [['landing','get','d'], 'landing/d', { ...preview, draft }],
  [['landing','status','d'], 'landing/d/status', preview],
  [['landing','refresh','d'], 'landing/d/refresh', preview, {}],
  [['landing','revoke','d'], 'landing/d/revoke', { ...preview, status: 'revoked' }, {}],
]) {
  test(args.join(' ') + ' forwards contract and fails closed on forbidden', async t => {
    const { run, env, state, calls } = await fixture(t)
    state.body = response
    assert.deepEqual(await run(args, { env }), response)
    assert.deepEqual(calls, [[body ? 'POST' : 'GET', '/admin/catalog-cli/' + path, search, body]])
    state.status = 403
    state.body = { message: 'Denied ' + token }
    const error = await run(args, { env, code: 1 })
    assert.equal(error.code, 'FORBIDDEN')
    assert.ok(error.message && error.suggestion)
  })
}

test('local checks prevent writes and server issues retain warnings and suggestions', async t => {
  const { env, run, put, calls, state } = await fixture(t)
  const validate = ['landing','validate',file]
  for (const args of [['catalog','list','--limit','101'], ['catalog','list','--offset','-1'],
    ['catalog','list','--sort','bad'], ['catalog','list','--ids','a','--handles','b'],
    ['landing','preview',file,'--revision','0'], ['landing','get','..']]) {
    const error = await run(args, { env, code: 1 })
    assert.ok(error.code && error.message && error.suggestion)
  }
  assert.equal((await run(validate, { code: 1 })).code, 'UNAUTHORIZED')
  put(file, Buffer.from('{\n  "key": ??? }'))
  assert.match((await run(validate, { env, code: 1 })).message, /第 2 行第 10 列/)
  put(file, { ...draft, extra: true })
  assert.equal((await run(validate, { env, code: 1 })).errors[0].path, 'extra')
  assert.equal(calls.length, 0)
  put(file, draft)
  state.body = invalid
  for (const action of ['validate','preview']) {
    state.status = action === 'validate' ? 200 : 400
    const error = await run(['landing',action,file], { env, code: 1 })
    assert.deepEqual(error.errors, [issue])
    assert.deepEqual(error.warnings, [issue])
    assert.ok(error.code && error.message && error.suggestion)
  }
  for (const [status, body, code] of [[404,{ product: missing },'NOT_FOUND'], [503,{},'LANDING_UNAVAILABLE'], [401,{ code: 'CLI_LOGIN_REQUIRED' },'UNAUTHORIZED']]) {
    Object.assign(state, { status, body })
    const error = await run(['catalog','get','x'], { env, code: 1 })
    assert.equal(error.code, code)
    assert.ok(error.message && error.suggestion)
    if (status === 404) assert.deepEqual(error.product, missing)
  }
})

for (const status of [409,410]) test('watch debounces, survives invalid edits and stops on ' + status, { timeout: 15000 }, async t => {
  const { dir, put, env, state, calls } = await fixture(t)
  state.body = preview
  const child = spawn(process.execPath, [binary,'landing','preview',file,'--watch','--json'], {
    cwd: dir, env: { ...process.env, HOME: dir, USERPROFILE: dir, ...env },
  })
  t.after(() => child.kill())
  const exit = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const next = async () => JSON.parse((await lines.next()).value)
  assert.equal((await next()).revision, 1)
  put(file, Buffer.from('{\n"key":'))
  const syntax = await next()
  assert.match(syntax.message, /配置有误，已保留上个有效版本（revision 1），未更新.*第 2 行/)
  put(file, { ...draft, blocks: [] })
  assert.equal((await next()).errors[0].path, 'blocks')
  assert.equal(calls.length, 1)
  for (const revision of [2,3]) {
    state.body = { ...preview, revision }
    put(file, { ...draft, title: 'intermediate' })
    const updated = { ...draft, title: 'Edit ' + revision }
    put('temp', updated)
    fs.renameSync(join(dir,'temp'), join(dir,file))
    assert.equal((await next()).revision, revision)
    assert.deepEqual(calls.at(-1)[3], { draft: updated, draft_id: preview.draft_id, revision: revision - 1 })
  }
  state.status = status
  state.body = status === 409 ? { code: 'REVISION_CONFLICT', current_revision: 7, updated_by_name: 'Lin' } : { code: 'DRAFT_GONE' }
  put(file, draft)
  const error = await next()
  assert.equal(error.code, state.body.code)
  assert.ok(error.suggestion)
  if (status === 409) assert.equal(error.current_revision, 7)
  assert.equal((await exit)[0], 1)
  assert.equal(calls.length, 4)
  assert.equal(calls.at(-1)[3].revision, 3)
})

test('preview refuses to continue without a confirmed server revision', async t => {
  const { env, run, state, calls } = await fixture(t)
  state.body = { draft_id: 'draft_1' }
  const result = await run(['landing','preview',file,'--watch'], { env, code: 1 })
  assert.equal(result.event, 'error')
  assert.equal(result.code, 'INVALID_PREVIEW_RESPONSE')
  assert.equal(calls.length, 1)
})
