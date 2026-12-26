import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, get } from 'node:http'
import { once } from 'node:events'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, readdir, rm, readFile, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { createProcessor } from '../container/server.mjs'

async function listen(server, t) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return 'http://127.0.0.1:' + server.address().port
}

test('real HTTP processor', async t => {
  const fixtures = await mkdtemp(join(tmpdir(), 'fixtures-'))
  const root = await mkdtemp(join(tmpdir(), 'test-media-'))
  t.after(() => Promise.all([fixtures, root].map(dir => rm(dir, { recursive: true, force: true }))))
  const secret = randomUUID()
  let input
  const source = await listen(createServer((req, res) => {
    if (req.url === '/redirect') return res.writeHead(302, { location: 'https://evil.example/foo' }).end()
    if (req.url === '/chunked') res.write('abc')
    res.end(input)
  }), t)
  const open = (url, signal) => new Promise((resolve, reject) => {
    assert.equal(new URL(url).hostname, 'pds.aliyunfile.com')
    get(source + new URL(url).pathname, { signal }, resolve).on('error', reject)
  })
  const service = await listen(createProcessor({ root, secret, open }), t)
  function request(filename, media_kind = 'image', path = '/', max_bytes = 20000000) {
    const body = JSON.stringify({ filename, media_kind, download_url: 'https://pds.aliyunfile.com' + path, max_bytes })
    const nonce = randomUUID(), ts = String(Math.floor(Date.now() / 1000))
    const sig = createHmac('sha256', secret).update([ts, nonce, body].join('\n')).digest('hex')
    return () => fetch(service + '/transcode', { method: 'POST', body,
      headers: { 'X-Nonce': nonce, 'X-Timestamp': ts, 'X-Signature': sig } })
  }
  async function clean() {
    for (let i = 0; i < 100 && (await readdir(root)).length; i++) await wait(10)
    assert.deepEqual(await readdir(root), [])
  }
  assert.equal((await fetch(service + '/transcode', { method: 'POST', body: '{}' })).status, 401)
  for (const ext of ['jpg', 'png', 'bmp', 'bmp-as-png', 'mp4']) await t.test(ext, async () => {
    const video = ext === 'mp4'
    const name = ext + '.' + ext.split('-')[0]
    const file = join(fixtures, name)
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
      'color=red:s=' + (video ? '320x160' : '2600x1300') + ':d=0.4',
      ...(video ? ['-c:v', 'libx264'] : ['-frames:v', '1', '-threads', '1']), file])
    input = await readFile(file)
    const send = request(ext === 'bmp-as-png' ? 'fallback.png' : name, video ? 'video' : 'image')
    const res = await send()
    assert.equal(res.status, 200)
    const out = Buffer.from(await res.arrayBuffer())
    const header = key => res.headers.get(key)
    assert.equal(header('X-Media-Sha256'), createHash('sha256').update(out).digest('hex'))
    assert.equal(+header('X-Source-Bytes'), input.length)
    assert.equal(+header('X-Output-Bytes'), out.length)
    assert.equal(+header('X-Media-Width'), video ? 320 : 2400)
    assert.equal(+header('X-Media-Height'), video ? 160 : 1200)
    assert.equal(+header('X-Media-Duration-Ms'), video ? 400 : 0)
    if (video) {
      assert.ok(out.indexOf('moov') > 0 && out.indexOf('moov') < out.indexOf('mdat'))
      await writeFile(file, out)
      assert.match(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,pix_fmt', file]).toString(), /h264[\s\S]+yuv420p/)
    } else assert.equal(out.toString('ascii', 8, 12), 'WEBP')
    await clean()
    assert.equal((await send()).status, 401)
  })
  for (const [path, status] of [['/redirect', 400], ['/chunked', 413], ['/', 413]]) {
    assert.equal((await request('a.jpg', 'image', path, 1)()).status, status)
    await clean()
  }
  input = Buffer.from('invalid')
  assert.equal((await request('a.png')()).status, 422)
  await clean()
})
