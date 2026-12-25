import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { main, parse } from '../cli.mjs'
import { paths } from '../compressor.mjs'
import { sourceUpdatedAt } from '../pds-client.mjs'
import { candidates, formatPush } from '../pusher.mjs'
import { initialize, save } from '../state.mjs'

const order_no = 'CD26DEC0035', stage = 'cad'
const image = suffix => 'RIFF0000WEBP' + suffix
const headers = { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable', 'If-None-Match': '*' }
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pds-push-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await initialize(root)
  const manifest = join(root, 'reports/2026-12-v2-manifest.json')
  const checkpoint = join(root, 'state/checkpoint.jsonl'), receipts = join(root, 'state/push.jsonl')
  const rows = [], records = [], files = []
  for (const [i, text] of ['first', 'second', 'third'].map(image).entries()) {
    const row = { order_no, stage, file_id: 'f' + i, revision_id: 'r' + i, decision: 'include',
      original_name: '3D图.jpg', pds_sha1: i ? null : 'a'.repeat(40) }
    if (i) row.source_updated_at = '2026-12-02T03:04:05.000Z'
    const hash = createHash('sha256').update(text).digest('hex')
    const { local, r2_key } = paths(stage, hash, 'webp')
    const path = join(root, local)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
    rows.push(row)
    records.push({ ...row, r2_key, r2_sha256: hash, size_processed: text.length })
    files.push(path)
  }
  await save(manifest, { items: rows })
  const lines = [{ ...records[0], size_processed: 100 }, ...records].map(r => JSON.stringify(r) + '\n').join('')
  await writeFile(checkpoint, lines + '{"interrupted":')
  return { root, manifest, rows, records, files, checkpoint, receipts, concurrency: 4 }
}

test('scan source timestamp and push parser defaults, filters and strict opt-in', () => {
  assert.equal(sourceUpdatedAt({ updated_at: '2026-12-01T08:00:00+08:00' }), '2026-12-01T00:00:00.000Z')
  assert.equal(sourceUpdatedAt({}), null)
  const args = ['push', '--manifest', 'm', '--api-base', 'https://example.test', '--orders', order_no, '--limit-orders', '1']
  const opts = parse(args)
  assert.equal(opts.concurrency, 4)
  assert.equal(opts.tokenEnv, 'D4U_API_TOKEN')
  assert.equal(opts.apply, false)
  assert.equal(opts.limitOrders, 1)
  assert.deepEqual(opts.orders, [order_no])
  for (const extra of [['--apply=false'], ['--limit-orders', '0'], ['--batch-id', '../x'], ['--token', 'x']])
    assert.throws(() => parse([...args, ...extra]))
})

test('latest matching checkpoint, partial tail, stage protection, stale revisions and missing checkpoints', async t => {
  const f = await fixture(t)
  const { files } = await candidates(f)
  assert.equal(files.length, 3)
  assert.equal(files[0].item.source_updated_at, null)
  assert.equal(files[1].item.source_updated_at, f.rows[1].source_updated_at)
  assert.ok((await readFile(f.checkpoint, 'utf8')).endsWith('{"interrupted":'))
  assert.equal((await candidates({ ...f, orders: ['GF1'] })).files.length, 0)
  for (const change of [{ pds_sha1: 'b'.repeat(40) }, { pds_sha1: null, revision_id: 'stale' }, { file_id: 'other' }]) {
    await save(f.manifest, { items: [{ ...f.rows[0], ...change }, ...f.rows.slice(1)] })
    const batch = await candidates(f)
    assert.equal(batch.incomplete, 1)
    assert.equal(batch.files.length, 0)
  }
  await save(f.manifest, { items: [...f.rows, { ...f.rows[0], decision: 'protected_admin_stage' }] })
  assert.equal((await candidates(f)).protectedStages, 1)
  assert.equal((await candidates(f)).files.length, 0)
})

test('forged key, missing output, symlink escape, byte and SHA-256 changes fail before API calls', async t => {
  const f = await fixture(t)
  await writeFile(f.files[0], image('wrong'))
  await assert.rejects(candidates(f), /Processed file mismatch/)
  await appendFile(f.files[0], '!')
  await assert.rejects(candidates(f), /Processed file mismatch/)
  await rm(f.files[0])
  await assert.rejects(candidates(f), { code: 'ENOENT' })
  await symlink(f.manifest, f.files[0])
  await assert.rejects(candidates(f), /Invalid processed path/)
  await writeFile(f.checkpoint, JSON.stringify({ ...f.records[0], r2_key: '../escape' }) + '\n')
  await save(f.manifest, { items: [f.rows[0]] })
  await assert.rejects(candidates(f), /Invalid processed path/)
})

test('offline HTTP dry run, immutable PUT, retry, 412, interrupted commit, resume, replay and safe receipts', async t => {
  const f = await fixture(t)
  const token = randomUUID(), plan_token = randomUUID(), signature = randomUUID()
  process.env.PDS_LOCAL_TEST_BEARER = token
  t.after(() => { delete process.env.PDS_LOCAL_TEST_BEARER })
  const calls = [], keys = f.records.map(r => r.r2_key)
  const stored = new Set([keys[2]])
  let writes = 0, commits = 0, retries = 0
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const text = Buffer.concat(chunks).toString()
    if (req.method === 'PUT') {
      assert.equal(req.headers.authorization, undefined)
      for (const [k, v] of Object.entries(headers)) assert.equal(req.headers[k.toLowerCase()], v)
      assert.equal(+req.headers['content-length'], Buffer.byteLength(text))
      const i = +req.url.split('?')[0].slice(1)
      calls.push('put')
      assert.equal(text, image(['first', 'second'][i]))
      if (!i && !retries++) return res.writeHead(429).end()
      stored.add(keys[i])
      return res.writeHead(i ? 412 : 200).end()
    }
    const action = req.url.split('/').pop()
    calls.push(action)
    assert.equal(req.headers.authorization === 'Bearer ' + token, true)
    const body = JSON.parse(text)
    const send = data => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
    if (action === 'plan') {
      assert.equal(body.items[0].source_updated_at, null)
      assert.equal(body.items[1].source_updated_at, f.rows[1].source_updated_at)
      assert.doesNotMatch(text, /original_name|3D图|processed\//)
      return send({ details: [{ order_no, stage, status: writes ? 'already_committed' : 'ready',
        mode: writes ? null : 'replace_croper', replace_count: writes ? 0 : 2, duplicate_count: writes ? 3 : 0,
        r2_keys: writes ? [] : keys, plan_token: writes ? undefined : plan_token }],
        objects: writes ? [] : keys.map(r2_key => ({ r2_key, status: stored.has(r2_key) ? 'already_exists' : 'missing' })) })
    }
    if (action === 'presign') {
      assert.ok(body.plan_tokens.length === 1 && body.plan_tokens[0] === plan_token)
      return send({ objects: keys.map((r2_key, i) => stored.has(r2_key) ? { r2_key, status: 'already_exists' } :
        { r2_key, status: 'upload', headers, upload_url: base + '/' + i + '?signature=' + signature }) })
    }
    assert.equal(action, 'commit')
    assert.ok(body.plan_token === plan_token)
    assert.equal(stored.size, 3)
    if (!commits++) return res.writeHead(503).end(signature)
    writes++
    send({ order_no, stage, status: 'committed', inserted_count: 3, replaced_count: 2 })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const base = 'http://127.0.0.1:' + server.address().port
  const report = join(f.root, 'reports/push.json')
  const args = ['push', '--manifest', f.manifest, '--workdir', f.root, '--api-base', base, '--batch-id', 'local',
    '--token-env', 'PDS_LOCAL_TEST_BEARER', '--report', report, '--json']
  const dry = await main(args)
  assert.deepEqual(calls, ['plan'])
  assert.equal(dry.r2_reused_objects, 1)
  assert.equal(dry.r2_upload_objects, 2)
  assert.equal(dry.r2_upload_bytes, 35)
  assert.equal(dry.replace_croper_stages, 1)
  assert.equal(dry.replace_croper_rows, 2)
  assert.match(formatPush(dry), /只读对账/)
  await assert.rejects(readFile(f.receipts), { code: 'ENOENT' })
  const dryReport = await readFile(report, 'utf8')
  args.push('--apply')
  await assert.rejects(main(args), /Import HTTP 503/)
  assert.equal(writes, 0)
  const applied = await main(args)
  assert.equal(applied.inserted_count, 3)
  assert.equal(applied.replaced_count, 2)
  const replay = await main(args)
  assert.equal(replay.new_files + replay.inserted_count + replay.replaced_count + replay.r2_upload_objects, 0)
  assert.equal(writes, 1)
  assert.equal(calls.filter(c => c === 'put').length, 3)
  const log = await readFile(f.receipts, 'utf8')
  const receipts = log.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(receipts.map(r => r.status), ['committed', 'already_committed'])
  assert.equal(receipts[0].reused_count, 3)
  for (const output of [log, dryReport, await readFile(report, 'utf8'), JSON.stringify(applied)]) {
    for (const sensitive of [token, signature, plan_token, 'signature=', 'plan_token', 'upload_url', '3D图'])
      assert.equal(output.includes(sensitive), false)
  }
})
