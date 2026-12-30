import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFile, copyFile, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { classify, orderNumber, protectedStages, safeName } from '../classifier.mjs'
import { parse } from '../cli.mjs'
import { paths } from '../compressor.mjs'
import { createClient } from '../pds-client.mjs'
import { candidates } from '../pusher.mjs'
import { delta, scan, scanFinished, scanRecent, sync } from '../pipeline.mjs'
import { checkpoints, defaultRoot, digest, initialize, load, save } from '../state.mjs'

const order = 'CD26DEC0035'
async function workspace(t) {
  const root = await mkdtemp(join(process.env.PDS_TEST_WORKDIR || defaultRoot, '.pipeline-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await initialize(root)
  return root
}

test('order prefixes are anchored and case insensitive', () => {
  for (const id of [order, 'TE10', 'YP123', 'GF9']) assert.equal(orderNumber(id.toLowerCase() + ' sample'), id)
  for (const value of [' ' + order, 'ABC', 'CD26DE12']) assert.equal(orderNumber(value), null)
})

for (const [stage, names] of Object.entries({
  sketch: ['首稿.png', order.toLowerCase() + ' 圆盘吊坠.jpg', '12mm-22蛇头古巴_02.jpg', '6mm-古巴-W_01.jpg'],
  cad: ['大型排石.jpg', '排石确认.webp', '大型完成-改.png', '3d确认改1.jpg', order + '3D图.jpg'],
  wax: ['蜡模12.12.jpg', '蜡模12.25.mp4', '蜡模12.10/20261209_172437.jpg', '出蜡/IMG.mov'],
  casting: ['倒模12.15.mp4', '银模/IMG.png', '执模/sub/file.jpg'],
  finished: ['成品/IMG.jpg', '出货.mp4', '发货/IMG.avi'],
})) {
  test('include ' + stage, () => {
    for (const name of names) {
      const row = classify(order, name)
      assert.equal(row.stage, stage, name)
      assert.equal(row.decision, 'include')
    }
  })
}
test('versions and conservative fallback', () => {
  assert.equal(classify(order, '大型完成-改.jpg').version_hint, '-改')
  assert.equal(classify(order, '3D图改1.png').version_hint, '改1')
  for (const name of ['20261212_150318.mp4', 'IMG_xxxx.jpg', '蜡模/sub/a.jpg', '3D图.mp4',
    '首稿.mov', order + '3D.png', 'GF10.jpg']) {
    assert.equal(classify(order, name).decision, 'needs_review')
  }
})
test('global exclusions override all include and archive rules', () => {
  for (const ext of 'dxf stl 3dm obj xlsx pdf psd ai zip rar txt exe'.split(' ')) {
    assert.equal(classify(order, '成品/首稿.' + ext).reason, 'non_media_extension')
  }
  for (const token of '分色图 石资料 3d打印文件 打印文件 石重表 内部 工艺单 报价'.split(' ')) {
    assert.equal(classify(order, '蜡模12.12/' + token + '.jpg').reason, 'internal_factory_file')
    assert.equal(classify(order, '1/' + token + '.mp4').decision, 'blocked')
  }
  for (const dir of ['1', '123', '旧', 'BACKUP', '备份']) {
    assert.equal(classify(order, dir + '/蜡模/首稿.jpg').decision, 'archived_subdir')
  }
})
test('protected stages normalize both input shapes and fail closed for malformed rules', () => {
  const rows = [{ order_no: order.toLowerCase(), stage: 'sKetch' }]
  for (const input of [rows, { protected: rows }]) {
    const set = protectedStages(input)
    assert.equal(classify(order, '首稿.png', set).decision, 'protected_admin_stage')
    assert.equal(classify(order, '成品.png', set).decision, 'include')
    assert.equal(classify('GF10', '首稿.png', set).decision, 'include')
    assert.equal(classify(order, '内部首稿.png', set).decision, 'blocked')
  }
  for (const input of [null, {}, [{}], [{ order_no: order, stage: 'other' }]]) {
    assert.throws(() => protectedStages(input))
  }
})

test('scan masks free text, summarizes all decisions and sync protects old and merged manifests', async t => {
  const root = await workspace(t)
  const folder = (file_id, name) => ({ file_id, name, type: 'folder' })
  const file = (file_id, name) => ({ file_id, name, type: 'file', revision_id: '1', updated_at: '2026-12-02T03:04:05Z' })
  const tree = {
    root: [folder('y', '2026年')], y: [folder('m', '12月DEC')],
    m: [folder('o', order + ' PRIVATE'), folder('n', 'PRIVATE')],
    o: [folder('w', '蜡模'), folder('b', '1'), file('a', 'IMG_PRIVATE.png'), file('c', '出蜡.jpg')],
    w: [file('d', '分色图.jpg'), file('e', 'PRIVATE.jpg')], b: [file('f', '首稿.jpg')],
  }
  let calls = 0
  const client = { listAllFiles: id => tree[id], downloadToFile() { calls++ } }
  const protectedSet = protectedStages([{ order_no: order.toLowerCase(), stage: 'WAX' }])
  const options = { root, year: '2026年', month: '12月DEC', concurrency: 4, tag: 'test', protectedSet }
  const stats = await scan(client, options)
  assert.deepEqual(stats.counts, { include: 0, blocked: 1, archived_subdir: 1, needs_review: 1, protected_admin_stage: 2 })
  assert.equal(stats.samples['IMG_xxxx.png'], 1)
  const manifest = join(root, 'reports/test-manifest.json')
  for (const path of [manifest, join(root, 'reports/test-summary.md')]) assert.doesNotMatch(await readFile(path, 'utf8'), /PRIVATE/)
  const { items } = await load(manifest)
  assert.ok(items.every(row => row.source_updated_at === '2026-12-02T03:04:05.000Z'))
  const old = items.filter(i => i.stage === 'wax').map(i => ({ ...i, decision: 'include' }))
  await save(manifest, { items: old })
  assert.equal((await sync(client, { ...options, manifest })).processed, 0)
  await save(manifest, { items: [items.find(i => i.stage === 'wax'), ...old] })
  assert.equal((await sync(client, { root, concurrency: 4, manifest })).processed, 0)
  assert.equal(calls, 0)
  assert.deepEqual(await readdir(join(root, 'raw')), [])
})

test('client pagination, retry delays, concurrency, credential isolation and sanitized errors', async t => {
  const key = randomUUID()
  const previous = process.env.PDS_API_KEY
  process.env.PDS_API_KEY = key
  t.after(() => {
    if (previous === undefined) delete process.env.PDS_API_KEY
    else process.env.PDS_API_KEY = previous
  })
  let active = 0, peak = 0
  const delays = [], statuses = [429, 502], requests = []
  const client = createClient({ concurrency: 2, wait: ms => delays.push(ms), request: async (url, options) => {
    requests.push(options)
    if (statuses.length) return new Response(null, { status: statuses.shift() })
    if (url.pathname.endsWith('get_download_url')) return Response.json({ url: 'https://example.invalid/signed' })
    if (url.pathname.endsWith('search')) throw new Error(key)
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    const { marker } = JSON.parse(options.body)
    return Response.json({ items: [marker], next_marker: marker ? '' : 'more' })
  } })
  assert.deepEqual(await client.listAllFiles('root'), ['', 'more'])
  assert.deepEqual(delays, [500, 1000])
  await Promise.all(Array.from({ length: 6 }, () => client.listFiles('root')))
  assert.equal(peak, 2)
  assert.ok(requests[0].headers.Authorization === 'Bearer ' + key)
  await assert.rejects(client.searchFiles('query'), /^Error: PDS retries exhausted$/)
})

test('delta advances only on complete pagination and distinguishes change kinds', async t => {
  const root = await workspace(t)
  const options = { root, drive: '1070' }
  await delta({ getLastCursor: () => ({ cursor: 'a' }) }, { ...options, init: true })
  const path = join(root, 'state/delta-cursor.json')
  const first = { items: [{ action: 'create' }], next_cursor: 'b', has_more: true }
  await assert.rejects(delta({ listDelta: () => first }, options))
  assert.equal((await load(path)).cursor, 'a')
  const last = { items: [{ action: 'update' }, { deleted: true }, {}], next_cursor: 'c' }
  assert.deepEqual(await delta({ listDelta: cursor => cursor === 'a' ? first : last }, options),
    { added: 1, overwritten: 1, deleted: 1, unknown: 1 })
  assert.equal((await load(path)).cursor, 'c')
})

test('CLI validates flags before IO', () => {
  const scanArgs = ['scan', '--year', '2026年', '--month', '12月DEC']
  assert.equal(parse(scanArgs).tag, '2026-12')
  assert.equal(parse(['sync', '--manifest', 'file', '--protected-stages', 'guard']).protection, 'guard')
  assert.equal(parse(['delta', '--init-cursor']).drive, '1070')
  for (const args of [[], ['scan'], [...scanArgs, '--tag', '../x'], ['sync'], ['sync', '--manifest', 'x', '--orders', 'bad'],
    ['sync', '--manifest', 'x', '--keep-raw', '--clean-raw'], ['delta', '--concurrency', '0'],
    ['delta', '--drive-id', 'invalid'], ['delta', '--base-url', 'http://example.invalid']]) {
    assert.throws(() => parse(args))
  }
})

test('real WebP and H.264/AAC, SHA paths, resume, corrupt output repair and cleanup', async t => {
  const root = await workspace(t)
  const manifest = join(root, 'reports/input.json')
  const sources = {}
  const items = []
  for (const [id, size] of [['png', '2500x100'], ['bmp', '32x48'], ['mp4', '64x48']]) {
    const path = join(root, 'fixture.' + id)
    sources[id] = path
    execFileSync('/opt/homebrew/bin/ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=' + size,
      ...(id === 'mp4' ? ['-f', 'lavfi', '-i', 'anullsrc', '-t', '0.2'] : ['-frames:v', '1']), path])
    items.push({ order_no: order, stage: 'wax', decision: 'include', file_id: id, revision_id: 'v1',
      original_name: safeName('20261209_172437.' + id), pds_sha1: await digest(path, 'sha1'), size_raw: (await stat(path)).size })
  }
  await save(manifest, { items })
  const options = { root, manifest, concurrency: 3 }
  let calls = 0
  const client = { downloadToFile(id, tmp) { calls++; return copyFile(sources[id], tmp) } }
  assert.deepEqual(await sync(client, options), { processed: 3, skipped: 0, failed: 0 })
  const log = join(root, 'state/checkpoint.jsonl')
  await appendFile(log, '{"partial"')
  const state = await checkpoints(root)
  for (const item of items) {
    const row = state.get(item)
    const ext = item.file_id === 'mp4' ? 'mp4' : 'webp'
    const { local, r2_key } = paths('wax', row.r2_sha256, ext)
    assert.match(local, /^processed\/wax\/([0-9a-f]{2})\/\1[0-9a-f]{62}\.(mp4|webp)$/)
    assert.equal(row.r2_key, r2_key)
    assert.equal(row.r2_key, local.replace('processed', 'c365/order-media'))
    assert.ok(row.size_processed > 0)
    assert.equal(await digest(join(root, local)), row.r2_sha256)
    assert.deepEqual([row.width, row.height], { png: [2400, 96], bmp: [32, 48], mp4: [64, 48] }[item.file_id])
    if (ext === 'mp4') {
      const streams = execFileSync('/opt/homebrew/bin/ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,pix_fmt',
        '-of', 'json', join(root, local)])
      assert.deepEqual(JSON.parse(streams).streams, [{ codec_name: 'h264', pix_fmt: 'yuv420p' }, { codec_name: 'aac' }])
    }
  }
  assert.equal((await sync(client, options)).skipped, 3)
  assert.equal((await readFile(log, 'utf8')).trim().split('\n').length, 3)
  await writeFile(join(root, paths('wax', state.get(items[0]).r2_sha256, 'webp').local), 'broken')
  assert.deepEqual(await sync(client, { ...options, clean: true }), { processed: 1, skipped: 2, failed: 0 })
  assert.equal(calls, 3)
  assert.deepEqual(await readdir(join(root, 'raw', order)), [])
  await save(manifest, { items: [{ ...items[0], pds_sha1: '0'.repeat(40) }] })
  assert.equal((await sync(client, options)).failed, 1)
  assert.equal(JSON.parse(await readFile(join(root, 'state/failed.jsonl'))).error_code, 'sha1_mismatch')
  assert.deepEqual(await readdir(join(root, 'raw', order)), [])
})

test('redacted names are stable and internal media cannot be re-enabled by changing decision alone', async t => {
  for (const name of ['IMG_9876.jpg', '20261212_150318.mp4', '3D图改1.jpg', '首稿.png', 'private.webp']) {
    assert.equal(safeName(safeName(name)), safeName(name))
  }
  const root = await workspace(t)
  const manifest = join(root, 'reports/invalid.json')
  const item = { decision: 'include', stage: 'wax', file_id: 'id', order_no: order, revision_id: '1' }
  for (const original_name of ['分色图.jpg', '../other.jpg', 'original-private-name.jpg']) {
    await save(manifest, { items: [{ ...item, original_name }] })
    await assert.rejects(sync({}, { root, manifest, concurrency: 1 }), /Invalid manifest item/)
  }
  assert.deepEqual(await readdir(join(root, 'raw')), [])
})

test('numbered sketch drafts preserve revision labels', () => {
  for (const draft of ['初稿', '改稿', '二稿', '三稿', '终稿', '修改稿']) {
    for (const index of ['01', '02', '03', '04']) {
      const row = classify(order, draft + '_' + index + '.jpg')
      assert.equal(row.decision, 'include')
      assert.equal(row.stage, 'sketch')
      assert.equal(row.version_hint, draft === '初稿' ? null : draft)
    }
  }
  assert.equal(classify(order, '设计-改稿_01.jpg').version_hint, '改稿')
})

test('revision hints cover drive filenames without interpreting view numbers or unrelated words', () => {
  for (const [name, hint] of [
    ['g改稿_01.jpg', '改稿'], ['大型排石确认 改.jpg', '改'], ['确认 改.jpg', '改'],
    ['大型排石确认_改.webp', '改'], ['大型排石确认-改.jpg', '-改'], ['64.50g改.jpg', '改'],
    ['改1.png', '改1'], ['改2.jpg', '改2'], ['3D图-改2.png', '-改2'], ['3D图改12.jpg', '改12'],
    ['3D图改二.jpg', '改二'], ['3D图第2稿.jpg', '第2稿'], ['第十一稿_01.jpg', '第十一稿'],
    ['3D图v2.jpg', 'v2'], ['3D图-V３.png', 'V3'], ['3D图v12.jpg', 'v12'],
    ['首稿_01.jpg', null], ['冠军戒指-款1满钻_03.jpg', null], ['未改.jpg', null],
    ['3D图-改1-改2.jpg', 'ambiguous'],
  ]) assert.equal(classify(order, name).version_hint, hint, name)
  for (const name of ['g改稿_01.jpg', '第2稿_04.jpg', '改1_02.jpg', 'v3_03.jpg'])
    assert.equal(classify(order, name).stage, 'sketch', name)
})

test('root product views require an allowed keyword, index and image extension', () => {
  for (const product of '戒指 耳钉 耳环 链子模板 手链 项链 吊坠 牙套 手镯 手表'.split(' ')) {
    for (const suffix of ['_01.jpg', '_05.JPEG', '_09.webp']) {
      const row = classify(order, '金色' + product + '设计' + suffix)
      assert.equal(row.decision, 'include')
      assert.equal(row.stage, 'sketch')
    }
  }
  for (const name of ['image.png', '20261212_150318.mp4', '20261212_150318.jpg', '其他/戒指_01.jpg',
    '戒指_00.jpg', '戒指_10.jpg', '戒指_1.jpg', '戒指.jpg', '吊坠_02.png', '手链_03.mp4',
    '未知_01.jpg', '3D戒指_01.jpg', '初稿_01.mov', '改稿_05.jpg']) {
    assert.equal(classify(order, name).decision, 'needs_review', name)
  }
})

test('new sketch rules respect exclusions, explicit stages and admin protection', () => {
  const set = protectedStages([{ order_no: order, stage: 'sketch' }])
  for (const name of ['改稿_01.jpg', '戒指_09.webp']) {
    assert.equal(classify(order, name, set).decision, 'protected_admin_stage')
    assert.equal(classify(order, '分色图' + name).decision, 'blocked')
    assert.equal(classify(order, '旧/' + name).decision, 'archived_subdir')
    assert.equal(classify(order, '蜡模/' + name).stage, 'wax')
    assert.equal(classify(order, '3D确认' + name).stage, 'cad')
  }
})

test('historical CD years and mixed legacy admin IDs load together', () => {
  const historical = 'CD2022OCT168'
  assert.equal(orderNumber('cd2022oct168 备注'), historical)
  assert.equal(orderNumber('CD20222OCT168'), null)
  assert.deepEqual(parse(['sync', '--manifest', 'input', '--orders', 'cd2022oct168']).orders, [historical])
  const ids = [order, 'cd2022oct168', '#old_12-a', 'x1', 'z'.repeat(64)]
  const set = protectedStages({ protected: ids.map(order_no => ({ order_no, stage: 'Sketch' })) })
  for (const id of ids) {
    assert.equal(classify(id, '首稿.jpg', set).decision, 'protected_admin_stage')
  }
  assert.equal(classify(historical, historical + ' 设计.jpg', set).decision, 'protected_admin_stage')
  for (const order_no of ['', ' ', 'a', 'x'.repeat(65), '../x', 'a b', 'aß']) {
    assert.throws(() => protectedStages([{ order_no, stage: 'sketch' }]), /Invalid protected stage/)
  }
})

test('native HTTPS isolates redirects, retries interrupted streams and publishes only complete files', async t => {
  const root = await workspace(t)
  const previous = process.env.PDS_API_KEY
  process.env.PDS_API_KEY = randomUUID()
  t.after(() => {
    if (previous === undefined) delete process.env.PDS_API_KEY
    else process.env.PDS_API_KEY = previous
  })
  const path = join(root, 'download')
  await writeFile(path, 'old')
  const calls = [], delays = [], requests = []
  const steps = [429, 503, 'disconnect', 301, 302, 200]
  const client = createClient({
    request: async (_, options) => {
      requests.push(JSON.parse(options.body))
      return Response.json({ url: 'https://example.invalid/start' })
    },
    wait: async ms => {
      delays.push(ms)
      assert.equal(await readFile(path, 'utf8'), 'old')
    },
    get(url, options, receive) {
      calls.push({ url, options })
      const req = new EventEmitter()
      req.destroy = error => req.emit('error', error)
      const step = steps.shift()
      queueMicrotask(() => {
        if (step === 'timeout') return req.emit('timeout')
        const response = Readable.from(step === 'disconnect' ? (async function* () {
          yield 'incomplete'
          throw new Error('private network detail')
        })() : ['ok'])
        response.statusCode = step === 'disconnect' ? 200 : step
        response.complete = true
        response.headers = { location: step === 301 ? '/relative' : 'https://cdn.invalid/final' }
        receive(response)
      })
      return req
    },
  })
  await client.downloadToFile('id', path, '1040')
  assert.equal(requests[0].drive_id, '1040')
  assert.deepEqual(delays, [500, 1000, 2000])
  assert.equal(await readFile(path, 'utf8'), 'ok')
  assert.equal(calls[4].url.pathname, '/relative')
  assert.equal(calls[5].url.hostname, 'cdn.invalid')
  for (const { options } of calls) {
    assert.equal(options.agent, false)
    assert.equal(options.headers, undefined)
    assert.equal(options.timeout, 60_000)
    assert.ok(options.signal instanceof AbortSignal)
  }
  await writeFile(path, 'old')
  steps.push('timeout', 'timeout', 'timeout', 'disconnect', 403)
  await assert.rejects(client.downloadToFile('id', path), /^Error: PDS retries exhausted$/)
  await assert.rejects(client.downloadToFile('id', path), /PDS HTTP 403/)
  assert.deepEqual(delays.slice(3), [500, 1000, 2000])
  assert.equal(await readFile(path, 'utf8'), 'old')
  assert.ok(!(await readdir(root)).some(name => name.endsWith('.tmp')))
})

test('sync isolates bad files, retries special image headers via PNG and keeps failures private', async t => {
  const root = await workspace(t)
  const manifest = join(root, 'reports/input.json')
  const bmp = join(root, 'fixture.bmp')
  execFileSync('/opt/homebrew/bin/ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=32x32',
    '-frames:v', '1', bmp])
  const items = ['empty', 'broken', 'offline', 'video', 'valid'].map(file_id => ({
    file_id, stage: 'wax', order_no: order, decision: 'include', revision_id: 'v1',
    original_name: file_id === 'video' ? 'other.mp4' : 'other.jpg',
  }))
  await save(manifest, { items })
  const client = {
    async downloadToFile(id, tmp) {
      if (id === 'valid') return copyFile(bmp, tmp)
      await writeFile(tmp, id === 'empty' ? '' : 'PRIVATE')
      if (id === 'offline') throw new Error('PRIVATE signed URL')
    },
  }
  const counts = await sync(client, { root, manifest, concurrency: 2 })
  assert.deepEqual(counts, { processed: 1, skipped: 0, failed: 4 })
  const log = await readFile(join(root, 'state/failed.jsonl'), 'utf8')
  assert.doesNotMatch(log, /PRIVATE|signed URL|original_name/)
  const rows = log.trim().split('\n').map(line => JSON.parse(line))
  assert.equal(rows.length, 4)
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.file_id, row.error_code])), {
    empty: 'zero_bytes', offline: 'download_failed', video: 'ffmpeg_failed', broken: 'corrupt_media',
  })
  for (const row of rows) {
    assert.equal(row.r2_key, null)
    assert.equal(row.stage, 'wax')
    assert.equal(row.order_no, order)
    assert.ok(row.message && Date.parse(row.failed_at))
  }
  assert.equal(JSON.parse(await readFile(join(root, 'state/checkpoint.jsonl'))).file_id, 'valid')
  assert.deepEqual(await readdir(join(root, 'processed')), ['wax'])
  assert.ok(!(await readdir(join(root, 'raw', order))).some(name => name.endsWith('.tmp')))
})

test('CLI retries failed cached files, prints counts and optionally exits nonzero after sync', async t => {
  const root = await workspace(t)
  const manifest = join(root, 'reports/input.json')
  const raw = join(root, 'raw', order, 'bad_other.jpg')
  await save(raw, 'invalid')
  await save(manifest, { items: [{ file_id: 'bad', order_no: order, stage: 'wax', decision: 'include',
    original_name: 'other.jpg', pds_sha1: await digest(raw, 'sha1') }] })
  for (const strict of [false, true]) {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, '../cli.mjs'), 'sync',
      '--workdir', root, '--manifest', manifest, ...(strict ? ['--fail-on-error'] : [])],
    { encoding: 'utf8', env: { PATH: process.env.PATH, PDS_API_KEY: randomUUID() } })
    assert.equal(result.status, strict ? 1 : 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { processed: 0, skipped: 0, failed: 1 })
    assert.match(result.stderr, /Failed files: 1/)
  }
  assert.equal((await readFile(join(root, 'state/failed.jsonl'), 'utf8')).trim().split('\n').length, 2)
})

const finishedArgs = ['scan-finished', '--year', '2026', '--month', '202612,202611', '--tag', 'shipping']

test('scan-finished validates shipment scope before IO', () => {
  const options = parse([...finishedArgs, '--limit-days', '2', '--limit-orders', '1'])
  assert.equal(options.drive, '1040')
  assert.equal(options.rootName, 'B每日出货-Daily finished products')
  assert.equal(options.limitDays, 2)
  assert.equal(options.limitOrders, 1)
  for (const month of ['202613', '202612,', '202511', '12月DEC']) {
    assert.throws(() => parse(['scan-finished', '--year', '2026', '--month', month]))
  }
  assert.throws(() => parse([...finishedArgs, '--limit-days', '0']))
  assert.throws(() => parse([...finishedArgs.slice(0, -2), '--tag', '../x']))
})

test('finished includes typo days, deduplicates across months, protects and reviews without leaking remarks', async t => {
  const root = await workspace(t)
  const folder = (file_id, name) => ({ file_id, name, type: 'folder' })
  const updated_at = '2026-12-25T01:00:00.000Z'
  const file = (file_id, name) => ({ file_id, name, type: 'file', revision_id: '1', updated_at })
  const photo = file('photo', 'IMG_PRIVATE.jpg')
  const tree = {
    root: [folder('b', 'B每日出货-Daily finished products')], b: [folder('y', '2026')],
    y: [folder('dec', '202612'), folder('nov', '202611')],
    dec: [folder('typo', '20161215'), folder('day', '20261225')], nov: [folder('early', '20261130')],
    typo: [folder('normal', 'CD26DEC0647 PRIVATE'), folder('ignore', '2026122502')],
    day: [folder('repair', 'CD22APR078-TX返'), folder('protected', 'CD26NOV1627 rework')],
    early: [folder('again', 'CD26DEC0647')],
    normal: [photo, photo, folder('nested', '展示'), folder('old', '备份'), file('bad', '内部.jpg'),
      file('doc', 'PRIVATE.pdf'), file('gif', 'PRIVATE.gif'), file('shared', 'IMG.jpg')],
    nested: [file('video', 'video_PRIVATE.mp4')],
    repair: [file('review', 'PRIVATE.heic'), file('shared', 'IMG.jpg')],
    protected: [file('admin', 'IMG.webp')],
    again: [photo, ...Array.from({ length: 14 }, (_, i) => file('more' + i, 'PRIVATE.JPEG'))],
  }
  const client = { listAllFiles: id => tree[id] }
  const options = { ...parse(finishedArgs), root,
    protectedSet: protectedStages([{ order_no: 'CD26NOV1627', stage: 'finished' }]) }
  const stats = await scanFinished(client, options)
  assert.equal(stats.unmatched_folders, 1)
  assert.equal(stats.over_limit_orders, 1)
  assert.deepEqual(stats.order_months, { CD26DEC: 1, CD22APR: 1, CD26NOV: 1 })
  assert.deepEqual(stats.counts, { include: 16, needs_review: 2, protected_admin_stage: 1, blocked: 0, archived_subdir: 0 })
  const data = await load(join(root, 'reports/shipping-manifest.json'))
  const report = await readFile(join(root, 'reports/shipping-summary.md'), 'utf8')
  assert.doesNotMatch(JSON.stringify(data) + report, /PRIVATE/)
  assert.match(report, /超过 15 个的订单数 1/)
  assert.equal(data.drive_id, '1040')
  assert.equal(data.kind, 'finished')
  assert.ok(data.items.every(i => i.stage === 'finished' && i.drive_id === '1040' && i.source_updated_at === updated_at))
  const rows = Object.fromEntries(data.items.map(i => [i.file_id, i]))
  assert.equal(rows.photo.ship_date_folder, '20161215')
  assert.equal(rows.photo.original_name, 'IMG_xxxx.jpg')
  assert.equal(rows.photo.decision, 'include')
  assert.equal(rows.video.decision, 'include')
  assert.equal(rows.review.reason, 'rework_folder_review')
  assert.equal(rows.shared.decision, 'needs_review')
  assert.equal(rows.admin.decision, 'protected_admin_stage')
  const limited = await scanFinished(client, { ...options, limitDays: 1, limitOrders: 1 })
  assert.equal(limited.counts.include, 3)
  assert.equal(limited.orders, 1)
})

test('finished sync resolves drive per file, isolates checkpoints and supplies canonical push candidates', async t => {
  const root = await workspace(t)
  const manifest = join(root, 'reports/finished.json')
  const row = { order_no: order, stage: 'finished', decision: 'include', revision_id: 'v1',
    file_id: 'same', original_name: 'other.png' }
  const source = join(root, 'sample.png')
  execFileSync('/opt/homebrew/bin/ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=32x48',
    '-frames:v', '1', source])
  const drives = []
  const client = { downloadToFile(id, tmp, drive) { drives.push(drive); return copyFile(source, tmp) } }
  const options = { root, manifest, concurrency: 1 }
  await save(manifest, { drive_id: '1040', items: [row, { ...row, drive_id: '1070' },
    { ...row, order_no: 'CD26NOV1627', decision: 'protected_admin_stage' }] })
  assert.equal((await sync(client, options)).processed, 2)
  assert.deepEqual(drives, ['1040', '1070'])
  await save(manifest, { drive_id: '1040', items: [row] })
  const { files } = await candidates(options)
  assert.equal(files.length, 1)
  const hash = files[0].item.content_sha256
  assert.equal(files[0].r2_key, 'c365/order-media/finished/' + hash.slice(0, 2) + '/' + hash + '.webp')
  assert.equal(paths('finished', hash, 'mp4').r2_key, files[0].r2_key.replace('.webp', '.mp4'))
  await save(manifest, { items: [row] })
  assert.equal((await sync(client, options)).skipped, 1)
})

const recentArgs = ['scan-recent', '--since', '2026-12-01T08:00:00+08:00', '--tag', 'recent']

test('recent CLI validates time window, sort field and kind', () => {
  const defaults = parse(['scan-recent'])
  assert.equal(defaults.drive, '1070')
  assert.equal(defaults.kind, 'stages')
  assert.equal(defaults.timeField, 'created_at')
  assert.equal(defaults.concurrency, 6)
  assert.ok(Math.abs(Date.now() - Date.parse(defaults.since) - 30 * 86400000) < 5000)
  assert.equal(parse([...recentArgs, '--drive-id', '1040']).kind, 'finished')
  for (const args of [['--days', '0'], ['--kind', 'wax'], ['--time-field', 'name'],
    ['--since', 'yesterday'], ['--tag', '../x'], ['--since', recentArgs[2], '--days', '2']])
    assert.throws(() => parse(['scan-recent', ...args]))
})

test('recent pages cache ancestors, expand old gallery files and feed sync and push offline', async t => {
  const root = await workspace(t)
  const previous = process.env.PDS_API_KEY
  process.env.PDS_API_KEY = randomUUID()
  t.after(() => {
    if (previous === undefined) delete process.env.PDS_API_KEY
    else process.env.PDS_API_KEY = previous
  })
  const opts = { ...parse([...recentArgs, '--time-field', 'updated_at']), root,
    protectedSet: protectedStages([{ order_no: order, stage: 'wax' }]) }
  const created = '2026-12-09T03:00:00.000Z', old = '2026-10-09T03:00:00.000Z'
  const file = (file_id, created_at, parent_file_id = 'sub') => ({
    file_id, parent_file_id, created_at, updated_at: created, type: 'file', revision_id: '1', name: 'PRIVATE.png',
  })
  const fresh = file('new', created), wax = { ...file('wax', old, 'o'), name: '蜡模.jpg' }
  const parents = { sub: ['成品', 'o'], o: [order + ' PRIVATE', 'month'], month: ['10月OCT', 'root'] }
  const tree = { o: [wax, { type: 'folder', file_id: 'sub', name: '成品' }],
    sub: [fresh, ...[1, 2, 3].map(i => file('old' + i, old))] }
  const gets = [], searches = []
  const client = createClient({ ...opts, request: async (url, options) => {
    const body = JSON.parse(options.body)
    if (url.pathname === '/v2/file/search') {
      searches.push(body)
      return Response.json(body.marker ? { items: [wax] } :
        { items: [fresh, file('other', created, 'month')], next_marker: 'more' })
    }
    if (url.pathname === '/v2/file/get') {
      gets.push(body.file_id)
      const [name, parent_file_id] = parents[body.file_id]
      return Response.json({ name, parent_file_id })
    }
    return Response.json({ items: tree[body.parent_file_id] })
  } })
  const stats = await scanRecent(client, opts)
  assert.deepEqual(gets.sort(), ['month', 'o', 'sub'])
  assert.deepEqual(searches.map(s => s.marker), ['', 'more'])
  assert.deepEqual(searches[0], { drive_id: '1070', limit: 100, marker: '', order_by: 'updated_at DESC',
    query: 'type = "file" and (category = "image" or category = "video") and updated_at >= "2026-12-01T00:00:00"' })
  assert.equal(stats.active_orders, 1)
  assert.equal(stats.counts.protected_admin_stage, 1)
  assert.equal(stats.included.finished, 4)
  const manifest = join(root, 'reports/recent-manifest.json')
  const data = await load(manifest)
  assert.equal(data.since, '2026-12-01T00:00:00.000Z')
  assert.deepEqual(data.activity, [{ order_no: order, order_folder_ids: ['o'], latest_created_at: created, recent_hit_count: 2 }])
  assert.equal(data.items.filter(i => i.source_created_at === old && i.stage === 'finished').length, 3)
  assert.ok(data.items.every(i => i.drive_id === '1070' && i.source_updated_at === created))
  assert.doesNotMatch(JSON.stringify(data) + await readFile(join(root, 'reports/recent-summary.md'), 'utf8'), /PRIVATE/)
  const source = join(root, 'sample.png')
  execFileSync('/opt/homebrew/bin/ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=32x48',
    '-frames:v', '1', source])
  const local = { downloadToFile: (_, tmp) => copyFile(source, tmp) }
  const options = { root, manifest, concurrency: 2 }
  assert.equal((await sync(local, options)).processed, 4)
  assert.equal((await sync(local, options)).skipped, 4)
  assert.equal((await candidates(options)).files.length, 4)
})

test('recent finished restricts subtree, grouping every active shipment even with an order limit', async t => {
  const root = await workspace(t)
  const opts = { ...parse([...recentArgs, '--drive-id', '1040', '--root-name', 'B每日出货-Daily finished products',
    '--limit-orders', '1']), root }
  const parents = { b: [opts.rootName, 'root'], d: ['20161215', 'b'], e: ['20261225', 'b'],
    x: [order, 'root'], a: [order, 'd'], r: [order + '-TX返', 'e'], other: ['CD26NOV111', 'd'] }
  const file = id => ({ file_id: id, parent_file_id: id, name: 'IMG_PRIVATE.jpg', revision_id: '1' })
  const client = {
    getFile(id) {
      const [name, parent_file_id] = parents[id]
      return { name, parent_file_id }
    },
    searchFiles: (_, marker) => marker ? { items: [file('r')] } :
      { items: ['x', 'a', 'other'].map(file), next_marker: 'next' },
    listAllFiles: id => [file(id), file(id + 'old')],
  }
  const stats = await scanRecent(client, opts)
  assert.equal(stats.active_orders, 2)
  assert.equal(stats.orders, 1)
  const { items, activity } = await load(join(root, 'reports/recent-manifest.json'))
  assert.deepEqual(activity[0].order_folder_ids, ['a', 'r'])
  assert.equal(items.length, 4)
  assert.ok(items.every(i => i.stage === 'finished' && i.drive_id === '1040'))
  assert.equal(items.filter(i => i.reason === 'rework_folder_review').length, 2)
  assert.equal(items.filter(i => i.ship_date_folder === '20161215').length, 2)
  await assert.rejects(scanRecent({ ...client, searchFiles: () => ({ items: [], next_marker: 'loop' }) }, opts),
    /Repeated marker/)
  parents.a[1] = 'a'
  await assert.rejects(scanRecent(client, opts), /Invalid file metadata/)
})

test('factory estimates override stage and draft hints while CAD weights and product names remain eligible', () => {
  for (const path of [
    'CD26NOV0719实验室石重成本预估.jpg', 'CD25JUL601牙套-预估成本.jpg', 'CD26MAR0770-P-实验室钻石成本.jpg',
    'CD25APR103-P-实验室钻石预估 改.jpg', 'CD26APR0770-实验室石重预估图.JPG',
    'CD26AUG0517预估重量图.png', 'CD26AUG1042预估重量.jpg', '成本/初稿_01.jpg',
    '改稿\\预估重量图\\首稿.jpg', '成品/实验室明细预估.mp4', '成品/预估重量.mov',
    '改稿/核算_01.jpg', '核价/排石确认.jpg', '3D确认工费.jpg', '料费/出蜡.png', '银模进价.jpg', '成品底价.mov',
    'CD26AUG0517成本/首稿.jpg', 'CAD/预估重量成本.jpg',
  ]) {
    const result = classify('CD26AUG0517', path)
    assert.deepEqual([result.decision, result.reason, result.stage], ['blocked', 'internal_factory_file', null], path)
  }
  for (const [id, name, stage] of [
    ['CD25APR304', '-R-大型排石确认，预估银重70g 7# 改.jpg', 'cad'],
    ['CD25JUN8250', '-P-大型排石确认，预估石重85g.jpg', 'cad'],
    ['CD26FEB0056', ' 11.5mm 20实验室古巴链 WR.jpg', 'sketch'],
    ['CD26MAR0135', ' PROFIT吊坠.jpg', 'sketch'],
    ['CD26AUG0517', '吊坠.jpg', 'sketch'], ['CD26AUG0517', '排石确认预估金重.jpg', 'cad'],
    ['CD26AUG0517', '排石确认预估重量.jpg', 'cad'], ['CD26AUG0517', '3D预估重量图.jpg', 'cad'],
    ['CD26AUG0517', 'cad预估重量.jpg', 'cad'], ['CD26AUG0517', '预估款式.jpg', 'sketch'],
  ]) {
    const result = classify(id, id + name)
    assert.deepEqual([result.decision, result.stage], ['include', stage], name)
  }
  assert.equal(classify('TE1', '实验室/TE1预估银重.jpg').stage, 'sketch')
  assert.equal(classify('TE1', '预估重量/排石确认.jpg').stage, 'cad')
})

test('lab estimate diagnostics omit free text', () => {
  assert.equal(safeName('实验室private预估.jpg'), 'other.jpg')
})
