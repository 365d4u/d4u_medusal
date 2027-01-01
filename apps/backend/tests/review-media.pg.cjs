// node --require ts-node/register --test tests/review-media.pg.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { createHash, randomUUID } = require('node:crypto')
const { setTimeout: wait } = require('node:timers/promises')
const { runMigrations } = require('graphile-worker')
const { database, closeSharedPools } = require('../src/db/pool')
const { websiteTasks } = require('../src/worker/registry')
const { backfill } = require('../src/worker/review-media-opt-backfill')
const { optimizeReview } = require('../src/lib/review-media/optimize')
const { rollback, snapshot } = require('../src/lib/review-media/store')
const { task, cdn } = require('../src/lib/review-media/queue')
const { POST: feedback } = require('../src/api/store/feedback/route')
const { POST: manage } = require('../src/api/admin/store-management/[section]/route')
const { reviews } = require('../src/lib/catalog-cli/reviews')

async function fixture(t) {
  const pg = (bin, ...args) => execFileSync(bin, args, { encoding: 'utf8' })
  assert.match(pg('initdb','--version'), / 17\./)
  const dir = mkdtempSync('/tmp/review-media-')
  const before = process.env
  let started = false
  t.after(async () => {
    process.env = before
    await closeSharedPools()
    if (started) pg('pg_ctl', '-D', dir + '/db', '-m', 'fast', '-w', 'stop')
    rmSync(dir, { recursive: true })
  })
  pg('initdb', '-D', dir + '/db', '-A', 'trust', '-U', 'postgres', '-E', 'UTF8', '--locale=C')
  pg('pg_ctl', '-D', dir + '/db', '-l', dir + '/pg.log', '-o', "-F -h '' -k " + dir, '-w', 'start')
  started = true
  process.env = { PATH: before.PATH, NODE_ENV: 'test', BUSINESS_ENVIRONMENT: 'production',
    STOREFRONT_URL: 'https://www.365d4u.com', DATABASE_URL: 'postgresql://postgres@localhost/postgres?host=' + dir }
  const db = database(process.env.DATABASE_URL)
  db.on('error', assert.fail)
  await runMigrations({ pgPool: db })
  await db.query('CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,' +
    'created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);' +
    'CREATE UNIQUE INDEX active_key ON d4u_content_record(key) WHERE deleted_at IS NULL;' +
    "CREATE FUNCTION d4u_invoice_actor_name(text) RETURNS text LANGUAGE sql AS 'SELECT $1'")
  return db
}

const video = { type: 'video', url: cdn + 'judgeme/sample.MOV' }
const photo = { type: 'image', url: cdn + 'c365/medusa/p.png' }
const mp4 = { type: 'video', url: cdn + 'reviews/clip.mp4' }
const file = media => media.url.slice(cdn.length)
const probe = async media => ({ source_key: file(media), size: media.type === 'image' ? 600000 : 3000000,
  mime: media.type === 'image' ? 'image/png' : media.url.endsWith('.MOV') ? 'video/quicktime' : 'video/mp4', etag: 'v1' })

async function cloud(media, bytes, invalid = false) {
  const source = await probe(media)
  const sha256 = '1'.repeat(64)
  const digest = createHash('sha256').update(source.source_key + '\n' + sha256).digest('hex')
  const ext = media.type === 'video' ? 'mp4' : 'webp'
  const r2_key = 'c365/review-media-opt/' + digest.slice(0,2) + '/' + digest + '.' + ext
  const content_type = media.type + '/' + ext
  const job = { job_id: randomUUID(), slot: 5 }
  return async (path, data) => {
    if (path === '/review-media/head') {
      if (data.source_key === source.source_key) return source
      assert.equal(data.source_key, r2_key)
      return { source_key: r2_key, size: bytes, mime: invalid ? 'text/html' : content_type, etag: 'v2' }
    }
    if (path === '/review-media/jobs') return { ...job, status: 'running' }
    assert.equal(path, '/jobs/5/' + job.job_id)
    return { ...job, status: 'completed', result: { source, sha256, source_bytes: source.size, bytes, content_type, r2_key } }
  }
}

test('PG17 locked updates, backfill, retries, deduplication, reversible URLs and automatic Graphile jobs', async t => {
  const db = await fixture(t)
  assert.equal(typeof websiteTasks(db)[task], 'function')
  const jobs = async () => (await db.query('SELECT * FROM graphile_worker.jobs ORDER BY id')).rows
  const original = { id: 'old', status: 'pending', content: video.url, media: [video, photo, mp4, video] }
  await db.query("INSERT INTO d4u_content_record(id,key,payload) VALUES('r','reviews',$1)",
    [{ revision: 1, reviews: [original] }])
  const dry = await backfill(db, ['--dry-run'], probe)
  assert.deepEqual([dry.total,dry.videos,dry.images,dry.bytes], [3,2,1,6600000])
  assert.equal((await jobs()).length, 0)
  for (let i = 0; i < 2; i++) await backfill(db, ['--enqueue','--only','images','--limit','1'], probe)
  const queued = await jobs()
  assert.equal(queued.length, 1)
  assert.equal(queued[0].task_identifier, task)
  assert.ok(queued[0].priority > 80)
  assert.equal(queued[0].queue_name, task)
  await assert.rejects(backfill(db, ['--rollback']))
  await assert.rejects(backfill(db, ['--dry-run','--enqueue']))

  // Hold a row lock without the app advisory lock. The worker's first read still
  // sees the old document and must wait, then edit the newest committed version.
  const tx = await db.connect()
  const other = { id: 'new', content: 'new submission', media: [] }
  let pending
  try {
    await tx.query('BEGIN')
    await tx.query("UPDATE d4u_content_record SET payload=$1 WHERE key='reviews'",
      [{ revision: 2, reviews: [other, { ...original, status: 'approved' }] }])
    pending = optimizeReview(db, video, await cloud(video, 3100000), 0)
    let locked = false
    for (let i = 0; i < 100 && !locked; i++) {
      await wait(10)
      locked = (await db.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%FOR UPDATE%'")).rowCount > 0
    }
    assert.ok(locked)
    await tx.query('COMMIT')
  } finally { await tx.query('ROLLBACK'); tx.release() }
  await pending
  const { doc, state } = await snapshot(db)
  assert.deepEqual(doc.reviews[0], other)
  assert.equal(doc.reviews[1].status, 'approved')
  assert.equal(doc.reviews[1].content, video.url)
  assert.equal(doc.revision, 3)
  assert.equal(state[video.url].status, 'optimized')
  assert.equal(doc.reviews[1].media[0].url, state[video.url].optimized_url)
  assert.equal(doc.reviews[1].media[3].url, state[video.url].optimized_url)
  await optimizeReview(db, video, assert.fail, 0)
  await optimizeReview(db, photo, await cloud(photo, 600000), 0)
  await optimizeReview(db, photo, assert.fail, 0)
  assert.equal((await snapshot(db)).state[photo.url].status, 'skipped_not_smaller')
  await assert.rejects(optimizeReview(db, mp4, await cloud(mp4, 100, true), 0))
  assert.equal((await snapshot(db)).state[mp4.url].status, 'failed')
  await optimizeReview(db, mp4, await cloud(mp4, 100), 0)
  assert.equal((await snapshot(db)).state[mp4.url].status, 'optimized')
  assert.equal((await backfill(db, ['--rollback','--all','--dry-run'])).restored, 3)
  assert.equal((await backfill(db, ['--rollback','--url',video.url])).restored, 2)
  assert.equal((await rollback(db, undefined, false)).restored, 1)
  await optimizeReview(db, video, assert.fail, 0)
  assert.deepEqual((await snapshot(db)).doc.reviews[1], { ...original, status: 'approved' })

  const big = { type: 'video', url: cdn + 'reviews/bigger.mp4' }
  await db.query("UPDATE d4u_content_record SET payload=jsonb_set(payload,'{reviews,0,media}',$1) WHERE key='reviews'",
    [JSON.stringify([big])])
  await optimizeReview(db, big, await cloud(big, 3100000), 0)
  assert.equal((await snapshot(db)).state[big.url].status, 'skipped_not_smaller')
  assert.deepEqual((await snapshot(db)).doc.reviews[0].media, [big])
  assert.equal((await backfill(db, ['--dry-run'], assert.fail)).total, 0)

  const clip = () => cdn + 'c365/medusa/review-' + randomUUID() + '-01K5HAXGE5E8RXRDA0E07DW96K.mp4'
  const urls = [clip(),clip(),clip()]
  const item = { reviewer_name: 'Ann', rating: 5, content: 'Example' }
  const response = { json: value => value, status: assert.fail }
  const submitted = await feedback({ body: { type: 'review', ...item, email: 'guest@example.org', name: 'Ann',
    media: [{type:'video',url:urls[0]}] }, headers: {}, socket: {remoteAddress:'192.0.2.1'} }, response)
  assert.equal(submitted.status, 'pending')
  const revision = (await snapshot(db)).doc.revision
  await manage({ params: {section:'reviews'}, staff_grant: {super_admin:true}, auth_context:{actor_id:'staff'},
    body: { revision, review:{...item,media:[{type:'video',url:urls[1]}]} } }, response)
  await reviews('upsert',{user_id:'admin',name:'Admin'},{ ...item, media:[urls[2]] },{})
  for (let i = 0; i < 100 && (await jobs()).length < 4; i++) await wait(10)
  const payloads = (await db.query('SELECT payload FROM graphile_worker._private_jobs')).rows
  assert.deepEqual(payloads.map(row => row.payload.url).sort(), [photo.url,...urls].sort())
})
