const assert = require('node:assert/strict')
const { test } = require('node:test')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { promisify } = require('node:util')
const { execFile } = require('node:child_process')
const { join } = require('node:path')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')

async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(),'banner-cli-'))
  const writes = []
  let slides = [{id:'a', image_url:'https://example.org/a?v=5', link_url:'/shop'}, {id:'b',enabled:false}]
  const server = createServer(async (req,res) => {
    assert.equal(req.url, '/admin/catalog-cli/banners')
    assert.equal(req.headers.authorization, 'Bearer local-test')
    if (req.method === 'POST') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw)
      assert.equal(body.revision, 'r'+writes.length)
      assert.match(req.headers['x-d4u-cli-command'], /^banner /)
      writes.push(body)
      slides = body.slides
    }
    res.end(JSON.stringify({ slides, server_now:'2026-12-31T00:00:00Z', revision:'r'+writes.length }))
  })
  server.listen(0,'127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); rmSync(home,{recursive:true,force:true}) })
  async function run(args, code=0) {
    const env = { ...process.env, HOME:home, USERPROFILE:home, D4U_TOKEN:'local-test',
      D4U_API_URL:'http://127.0.0.1:'+server.address().port }
    const result = await promisify(execFile)(process.execPath,
      [join(__dirname,'../dist/bin.js'),'banner',...args,'--json'],{env}).catch(e=>e)
    assert.equal(result.code ?? 0,code,result.stdout+result.stderr)
    return JSON.parse(result.stdout)
  }
  return {run,writes}
}

test('schedule dry run projects Beijing, UTC and DST-aware New York without writes', async t => {
  const { run,writes } = await fixture(t)
  const args = ['schedule','a','--starts-at','2027-01-01 09:30','--ends-at','2027-07-01T09:30:00+08:00']
  const preview = await run([...args,'--dry-run'])
  assert.equal(preview.dry_run,true)
  assert.equal(preview.slides[0].status,'scheduled')
  assert.deepEqual(preview.slides[0].start, { utc:'2027-01-01T01:30:00.000Z',
    beijing:'2027-01-01 09:30:00',new_york:'2026-12-31 20:30:00' })
  assert.equal(preview.slides[0].end.new_york,'2027-06-30 21:30:00')
  assert.equal(writes.length,0)
  await run([...args,'--revision',preview.revision])
  assert.equal(writes[0].slides[0].image_url,'https://example.org/a?v=5')
  await run(['schedule','a','--clear-start','--clear-end'])
  assert.equal(writes[1].slides[0].starts_at,null)
  assert.equal(writes[1].slides[0].ends_at,null)
})

test('all operations use revision, preserve order and validate arguments', async t => {
  const {run,writes} = await fixture(t)
  assert.equal((await run(['list'])).slides[1].status,'disabled')
  for (const args of [['enable','b'],['disable','a'],['remove','a'],['reorder','b,a'],
    ['update','a','--title','test'],['add','--pc-image','https://example.org/test.webp']])
    assert.equal((await run([...args,'--dry-run'])).dry_run,true)
  for (const args of [['add','--pc-image','./local.png'],['enable','a','--revision','old'],
    ['update','a','--enabled','1'],['update','a','--click-action','bad'],['schedule','a'],
    ['schedule','a','--starts-at','2027-02-29 10:00'],['schedule','a','--ends-at','2027-01-01T01:00'],
    ['schedule','a','--clear-start','--starts-at','2027-01-01 10:00'],
    ['schedule','a','--starts-at','2027-01-01 10:00','--ends-at','2027-01-01 09:00'],
    ['update','a','--position','3'],['reorder','a,a'],['remove','unknown']])
    assert.ok((await run(args,1)).error)
  assert.equal(writes.length,0)
  const added = await run(['add','--pc-image','https://example.org/hero.webp','--position','2',
    '--click-action','contact_menu','--live-sale','true'])
  const row = added.slides[1]
  assert.equal(row.show_during_live_sale,true)
  assert.equal(row.click_action,'contact_menu')
  await run(['update',row.id,'--alt','Hero'])
  await run(['disable',row.id])
  assert.equal((await run(['enable',row.id])).slides[1].alt,'Hero')
  await run(['remove',row.id])
  assert.deepEqual((await run(['reorder','b,a'])).slides.map(s=>s.id),['b','a'])
})
