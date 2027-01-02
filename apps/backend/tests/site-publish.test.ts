import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { gzipSync } from 'node:zlib'
import Fastify from 'fastify'
import { S3Client } from '@aws-sdk/client-s3'
import { Pool } from 'pg'
import { bootstrapSite } from '../scripts/site-bootstrap'
import { getMigrationStatus, runMigrations, assertMigrationsCurrent } from '../src/shared/db-migrate'
import { buildAstro, BuildFailure } from '../src/lib/site-publish/builder'
import { cloudflareVersions } from '../src/lib/site-publish/cloudflare-versions'
import { checkGuardrails, GuardrailError, sha256, unpackArchive } from '../src/lib/site-publish/guardrails'
import { privateArchives, SiteUnavailable } from '../src/lib/site-publish/storage'
import { registerSitePublishRoutes } from '../src/server/admin/site-publish'
import { createRouteMatcher, SITE_PUBLISH_ROUTES } from '../src/server/core/routes-manifest'
import { buildSitePreview } from '../src/worker/tasks/site-build-preview'
import * as site from '../src/shared/contracts/site-publish'

function archive(entries: [string, string, string?][]) {
  const blocks: Buffer[] = []
  for (const [name, content, type = '0'] of entries) {
    const body = Buffer.from(content)
    const header = Buffer.alloc(512)
    header.write(name)
    header.write(body.length.toString(8).padStart(11, '0'), 124)
    header.fill(32, 148, 156)
    header.write(type, 156)
    header.write('ustar', 257)
    header.write(header.reduce((n, b) => n + b, 0).toString(8).padStart(6, '0') + '\0 ', 148)
    blocks.push(header, body, Buffer.alloc((512 - body.length % 512) % 512))
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}
const page = 'src/content/pages/first.json'
const base = archive([[page, '{"title":"a"}']])
const next = archive([[page, '{"title":"b"}']])
const migrations = { dir: resolve(__dirname, '../src/db/migrations') }
const filename = readdirSync(migrations.dir).find(f => f.endsWith('_site_publish_tables.sql'))!

test('site SQL is transactional, uniquely versioned and visible to the shared migration scanner', async () => {
  assert.match(filename, /^\d{14}_site_publish_tables.sql$/)
  const sql = readFileSync(join(migrations.dir, filename), 'utf8')
  assert.doesNotMatch(sql, /DROP\s+TABLE|transaction=false/i)
  assert.equal(sql.match(/CREATE TABLE IF NOT EXISTS public\.d4u_site_/g)?.length, 6)
  const status = await getMigrationStatus({ query: async () => ({ rows: [] }) } as unknown as Pool, migrations)
  assert.ok(status.pending.includes(filename.slice(0, 14)))
})

test('ustar rejects traversal, links, devices, duplicate names and both size limits independently', () => {
  function denies(input: Buffer, rule = 'INVALID_ARCHIVE_PATH') {
    assert.throws(() => unpackArchive(input), (e: unknown) => e instanceof GuardrailError && e.violations[0].rule_code === rule)
  }
  for (const name of ['../x', '/x', 'a/../b', 'C:\\x', 'a\\..\\x', 'a//b']) denies(archive([[name, '']]))
  for (const type of ['1','2','3','4','6','x','L']) denies(archive([['link','',type]]))
  denies(archive([['dir/a',''],['./dir/a','']]))
  denies(archive(Array.from({ length: 2001 }, (_, i) => [String(i), ''])), 'ARCHIVE_TOO_MANY_FILES')
  denies(Buffer.alloc(20 * 1024 * 1024 + 1), 'ARCHIVE_TOO_LARGE')
  denies(gzipSync(Buffer.alloc(20 * 1024 * 1024 + 1)), 'ARCHIVE_TOO_LARGE')
  assert.equal(unpackArchive(base).get(page)?.toString(), '{"title":"a"}')
})

test('guardrails compare protected bytes, paths, links and anchor multiplicity, including deletions', () => {
  const before = unpackArchive(archive([['src/kit/header.astro', '<a data-track-id="top">'],
    [page, '{"trackId":"lead"}'], ['package.json','{}']]))
  const after = unpackArchive(archive([['src/kit/header.astro', '<a>'],
    [page, '{"title":"backdrop-blur","href":"https://bad.test/payit/"}']]))
  const { violations } = checkGuardrails(before, after, ['**'], [page])
  assert.equal(violations.filter(v => v.rule_code === 'PROTECTED_PATH_MODIFIED').length, 3)
  assert.equal(violations.filter(v => v.rule_code === 'MISSING_TRACKING_ANCHOR').length, 2)
  assert.ok(violations.some(v => v.rule_code === 'FORBIDDEN_BACKDROP_BLUR' && v.line === 1))
  assert.ok(violations.some(v => v.rule_code === 'BROKEN_INTERNAL_LINK'))
  const old = unpackArchive(archive([[page, '{}'], ['public/images/a.png', 'a']]))
  const edited = unpackArchive(archive([[page, '{"title":"new"}'], ['public/images/b.png', 'b']]))
  const result = checkGuardrails(old, edited, ['public/images/**','src/content/pages/**'], [])
  assert.deepEqual(result.violations, [])
  assert.deepEqual(result.diff, { added_count: 1, deleted_count: 1, modified_count: 1, files: [
    { path: page, change: 'modified' }, { path: 'public/images/a.png', change: 'deleted' },
    { path: 'public/images/b.png', change: 'added' },
  ] })
})

test('Cloudflare uses scoped bucket tokens, completion JWT, version URL and a separate 100% deployment', async () => {
  assert.throws(() => cloudflareVersions({}), SiteUnavailable)
  const calls: string[] = []
  const client = cloudflareVersions({ CF_ACCOUNT_ID: 'acct', CF_SITE_API_TOKEN: 'secret', CF_SITE_WORKER_NAME: 'lp' },
    async (url, init) => {
      const path = new URL(String(url)).pathname.split('/workers/')[1]
      calls.push(path)
      const ok = (result: object) => Response.json({ success: true, result })
      const body = init!.body
      if (path === 'assets/upload') {
        assert.equal(new Headers(init!.headers).get('authorization'), 'Bearer upload')
        assert.ok(body instanceof FormData)
        const part = [...body.values()][0] as Blob
        assert.equal(await part.text(), Buffer.from('page').toString('base64'))
        assert.match(part.type, /text\/html/)
        return ok({ jwt: 'complete' })
      }
      assert.equal(new Headers(init!.headers).get('authorization'), 'Bearer secret')
      if (path === 'subdomain') return ok({ subdomain: 'example' })
      if (path === 'scripts/lp/assets-upload-session') {
        const { hash, size } = JSON.parse(String(body)).manifest['/lp/index.html']
        assert.equal(size, 4)
        assert.match(hash, /^[a-f0-9]{32}$/)
        return ok({ jwt: 'upload', buckets: [[hash]] })
      }
      if (path === 'scripts/lp/versions') {
        assert.ok(body instanceof FormData)
        assert.equal(JSON.parse(String(body.get('metadata'))).assets.jwt, 'complete')
        return ok({ id: 'a1234567-1234' })
      }
      assert.equal(path, 'scripts/lp/deployments')
      assert.deepEqual(JSON.parse(String(body)), { strategy: 'percentage', versions: [{ version_id: 'a1234567-1234', percentage: 100 }] })
      return ok({ id: 'deploy1' })
    })
  const preview = await client.uploadPreviewVersion(new Map([['lp/index.html', Buffer.from('page')]]))
  assert.equal(preview.preview_url, 'https://a1234567-lp.example.workers.dev/lp/?__no_track=1')
  assert.equal(calls.length, 4)
  assert.equal(await client.deployVersion(preview.cf_version_id), 'deploy1')
})

test('private R2 signing fails closed and binds size, checksum, content type and immutable PUT', async t => {
  const original = process.env
  t.after(() => { process.env = original })
  process.env = { BUSINESS_ENVIRONMENT: 'test' }
  assert.throws(privateArchives, SiteUnavailable)
  Object.assign(process.env, {
    R2_ENDPOINT: 'https://' + 'a'.repeat(32) + '.r2.cloudflarestorage.com',
    R2_BUCKET: 'public-test', R2_ACCESS_KEY_ID: 'public', R2_SECRET_ACCESS_KEY: 'public-secret',
    R2_PRIVATE_BUCKET: 'private-test', R2_PRIVATE_ACCESS_KEY_ID: 'private', R2_PRIVATE_SECRET_ACCESS_KEY: 'private-secret',
  })
  const storage = privateArchives()
  const signed = await storage.upload('site/uploads/test.tar.gz', next.length, sha256(next))
  const url = new URL(signed.upload_url)
  assert.match(url.pathname, /^\/private-test\/test_c365\/medusa-private\/site\/uploads\//)
  const headers = url.searchParams.get('X-Amz-SignedHeaders')!.split(';')
  for (const name of Object.keys(signed.required_headers)) assert.ok(headers.includes(name), name)
  assert.equal(url.searchParams.get('X-Amz-Expires'), '600')
  assert.equal(signed.required_headers['x-amz-meta-sha256'], sha256(next))
  assert.match(await storage.download('site/snapshots/test.tar.gz'), /private-test/)
  t.mock.method(S3Client.prototype, 'send', async () => ({
    ContentLength: next.length, Body: { transformToByteArray: async () => next },
  }))
  const key = 'site/uploads/test.tar.gz'
  await assert.rejects(storage.read(key, next.length + 1, sha256(next)), GuardrailError)
  await assert.rejects(storage.read(key, next.length, sha256(base)), GuardrailError)
  assert.deepEqual(await storage.read(key, next.length, sha256(next)), next)
})

test('isolation deletes temporary tree on builder failure without changing template files', async () => {
  const template = resolve(__dirname, '../../lp')
  if (!existsSync(join(template, 'node_modules'))) return
  let dir = ''
  await assert.rejects(buildAstro(unpackArchive(next), template, async cwd => {
    dir = cwd
    assert.equal(readFileSync(join(cwd, page), 'utf8'), '{"title":"b"}')
    assert.deepEqual(readdirSync(join(cwd, 'src/content/pages')), ['first.json'])
    throw new BuildFailure('failed')
  }), BuildFailure)
  assert.ok(dir && !existsSync(dir))
  assert.ok(!existsSync(join(template, page)))
})

test('all ten native Fastify routes enforce CLI version and Bearer authentication before data access', async t => {
  const app = Fastify()
  t.after(() => app.close())
  await registerSitePublishRoutes(app, { pool: () => { throw new Error() }, audit: () => {}, authenticate: async () => undefined })
  assert.equal(SITE_PUBLISH_ROUTES.length, 10)
  const matcher = createRouteMatcher()
  for (const entry of SITE_PUBLISH_ROUTES) {
    const method = entry.methods[0]
    const url = entry.pattern.replace(/:\w+/, 'id')
    assert.equal(matcher.match(method, url), entry)
    for (const version of ['', '0.0.1', 'invalid', '99.0.0']) {
      const response = await app.inject({ method, url, headers: { 'x-d4u-cli-version': version, authorization: 'Bearer d4u_cli_invalid' } })
      assert.equal(response.statusCode, version === '99.0.0' ? 401 : 426)
      site.siteErrorBodySchema.parse(response.json())
    }
  }
})

async function temporaryPg(t: TestContext) {
  const root = mkdtempSync('/tmp/site-publish-pg-')
  const data = join(root, 'data')
  const run = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { stdio: 'pipe' })
  run('initdb', '-D', data, '-U', 'postgres', '-A', 'trust', '--no-sync', '--locale=C', '--encoding=UTF8')
  run('pg_ctl', '-D', data, '-l', join(root, 'pg.log'), '-o', "-F -c listen_addresses='' -k " + root, '-w', 'start')
  const pool = new Pool({ host: root, database: 'postgres', user: 'postgres', port: 5432 })
  pool.on('error', error => assert.fail(error))
  pool.on('connect', client => client.on('error', error => assert.fail(error)))
  t.after(async () => {
    await pool.end()
    run('pg_ctl', '-D', data, '-m', 'immediate', '-w', 'stop')
    rmSync(root, { recursive: true, force: true })
  })
  await runMigrations(pool, migrations)
  await assertMigrationsCurrent(pool, migrations)
  assert.deepEqual(await runMigrations(pool, migrations), [])
  await pool.query(readFileSync(join(migrations.dir, filename), 'utf8'))
  const worker = await import('graphile-worker')
  await worker.runMigrations({ pgPool: pool })
  return pool
}

test('PG17 + Graphile + Fastify: idempotent upload, build, approval race, failed deploy and rollback history',
  { skip: spawnSync('initdb', ['--version']).status !== 0 || process.getuid?.() === 0 }, async t => {
    const pool = await temporaryPg(t)
    const app = Fastify()
    t.after(() => app.close())
    const deployments: string[] = []
    let rejectDeploy = false
    const audits: string[] = []
    await registerSitePublishRoutes(app, {
      pool: () => pool, audit: (_req, _user, command) => { audits.push(command) },
      authenticate: async token => ({
        is_super_admin: token === 'd4u_cli_admin', user_id: token === 'd4u_cli_admin' ? 'boss' : 'editor',
        permissions: ['landing-edit'], open_id: 'open', department_names: [], name: 'Operator', cli_domains: [],
      }),
      archives: () => ({
        upload: async () => ({ upload_url: 'https://r2.example/put', required_headers: {} }),
        download: async () => 'https://r2.example/get',
      }),
      deploy: async id => {
        if (rejectDeploy) throw new SiteUnavailable('Cloudflare failure')
        deployments.push(id)
        return 'deployment-' + deployments.length
      },
    })
    let i = 0
    async function call(path: string, body?: object, status = 200, key = String(++i), admin = false) {
      const response = await app.inject({ method: body ? 'POST' : 'GET', url: '/admin/catalog-cli/site/' + path,
        headers: { 'x-d4u-cli-version': '99.0.0', authorization: 'Bearer d4u_cli_' + (admin ? 'admin' : 'editor'),
          'idempotency-key': key, 'x-d4u-actor-mode': 'ai' }, payload: body })
      const data = response.json()
      if (status) assert.equal(response.statusCode, status, response.body)
      if (response.statusCode !== 200) site.siteErrorBodySchema.parse(data)
      return data
    }
    await call('status', undefined, 503)
    let baselineKey = ''
    const seed = () => bootstrapSite(pool, base, 'cf-live', 'ops', {
      snapshot: async key => { baselineKey = key },
    })
    const live = await seed()
    await assert.rejects(seed(), /already initialized/)
    assert.equal((await call('snapshot')).sha256, sha256(base))
    assert.equal((await call('status')).approval_mode, 'required')
    const upload = { base_version: 0, sha256: sha256(next), file_count: 1, size_bytes: next.length }
    const issue = 'previews/upload-url'
    const tooLarge = await call(issue, { ...upload, size_bytes: 20971521, file_count: 2001 }, 422)
    assert.equal(tooLarge.details.violations.length, 2)
    await call(issue, upload, 400, '')
    const signed = await call(issue, upload, 200, 'same')
    assert.deepEqual(await call(issue, upload, 200, 'same'), signed)
    assert.equal((await call(issue, { ...upload, file_count: 2 }, 409, 'same')).code, 'IDEMPOTENCY_CONFLICT')
    const request = { base_version: 0, summary: 'First preview', sha256: upload.sha256, upload_id: signed.upload_id }
    const old = await call(issue, upload)
    await pool.query("UPDATE d4u_site_upload SET expires_at=now()-interval '1 minute' WHERE upload_id=$1", [old.upload_id])
    await call('previews', { ...request, upload_id: old.upload_id }, 410)
    const conflict = await call('previews', { ...request, base_version: 1 }, 409)
    assert.equal(conflict.code, 'SITE_VERSION_CONFLICT')
    assert.equal(conflict.details.current_release_id, live)
    const first = await call('previews', request)
    const { rows: [job] } = await pool.query('SELECT payload FROM graphile_worker._private_jobs')
    assert.deepEqual(job.payload, { preview_id: first.preview_id })
    const publish = (preview_id: string) => ({ preview_id, release_note: 'Ship', base_version: 0 })
    assert.equal((await call('publish', publish(first.preview_id), 400)).code, 'SITE_PREVIEW_NOT_READY')
    const storage = () => ({
      read: async (key: string) => key === baselineKey ? base : next,
      snapshot: async (_key: string, body: Buffer) => { assert.deepEqual(body, next) },
    })
    const build = async (preview_id: string) => buildSitePreview(pool, { preview_id }, {
      storage, build: async () => ({ assets: new Map(), tail: 'ok' }),
      upload: async () => ({ preview_url: 'https://preview.example/?__no_track=1', cf_version_id: 'cf-next' }),
    })
    await build(first.preview_id)
    const detail = await call('previews/' + first.preview_id)
    assert.equal(detail.status, 'ready')
    assert.equal(detail.stage, 'cf_deploy')
    assert.equal(detail.actor_mode, 'ai_assisted')
    assert.equal(detail.diff_summary.modified_count, 1)
    await pool.query("UPDATE d4u_site_preview SET expires_at=now()-interval '1 minute'")
    assert.equal((await call('publish', publish(first.preview_id), 410)).code, 'SITE_PREVIEW_EXPIRED')
    await pool.query("UPDATE d4u_site_preview SET expires_at=now()+interval '1 hour'")
    const a = await call('publish', publish(first.preview_id))
    assert.equal(a.status, 'pending_approval')
    assert.equal((await call('approvals/' + a.approval_id)).actor_mode, 'ai_assisted')
    async function create() {
      const u = await call(issue, upload)
      return (await call('previews', { ...request, upload_id: u.upload_id })).preview_id
    }
    const bad = await create()
    await buildSitePreview(pool, { preview_id: bad }, { storage, build: async () => { throw new BuildFailure('x'.repeat(5000)) } })
    const failed = await call('previews/' + bad)
    assert.equal(failed.status, 'failed')
    assert.equal(failed.build_log_tail.length, 4096)
    assert.equal(failed.violations[0].rule_code, 'ASTRO_BUILD_FAILED')
    assert.equal((await call('publish', publish(bad), 422)).code, 'SITE_GUARDRAIL_FAILED')
    const second = await create()
    await build(second)
    const b = await call('publish', publish(second))
    const decision = (id: string) => 'approvals/' + id + '/decision'
    const approve = { decision: 'approve' }
    const rejectedId = await create()
    await build(rejectedId)
    const rejected = await call('publish', publish(rejectedId))
    await call(decision(rejected.approval_id), { decision: 'reject', reason: 'Edit' }, 200, 'reject', true)
    assert.equal((await call('approvals/' + rejected.approval_id)).status, 'rejected')
    await call(decision(rejected.approval_id), approve, 409, 'after-reject', true)
    assert.deepEqual(deployments, [])
    await call(decision(a.approval_id), approve, 403)
    rejectDeploy = true
    await call(decision(a.approval_id), approve, 503, 'approval', true)
    assert.equal((await call('status')).current_version, 0)
    rejectDeploy = false
    const [one, two] = await Promise.all([call(decision(a.approval_id), approve, 0, 'approval', true),
      call(decision(b.approval_id), approve, 0, 'approval2', true)])
    const winner = one.status === 'published' ? one : two
    const loser = winner === one ? two : one
    assert.equal(winner.version, 1)
    assert.equal(loser.code, 'SITE_VERSION_CONFLICT')
    assert.equal(loser.details.current_version, 1)
    assert.deepEqual(await call(decision(winner.approval_id), approve, 200,
      winner === one ? 'approval' : 'approval2', true), winner)
    const rollback = { expected_current_version: 1, target_release_id: live, reason: 'Restore' }
    await call('rollback', rollback, 403)
    const restored = await call('rollback', rollback, 200, 'restore', true)
    assert.equal(restored.version, 2)
    assert.deepEqual(await call('rollback', rollback, 200, 'restore', true), restored)
    assert.equal((await call('rollback', rollback, 409, 'stale', true)).code, 'SITE_VERSION_CONFLICT')
    assert.deepEqual(deployments, ['cf-next','cf-live'])
    const history = await call('releases?limit=3&offset=0')
    assert.equal(history.total, 3)
    assert.equal(history.items[0].rollback_from_release_id, winner.release_id)
    assert.equal(history.items[1].approved_by, 'boss')
    assert.deepEqual(history.items.map((r: site.SiteRelease) => r.is_current), [true,false,false])
    assert.equal((await call('snapshot')).sha256, sha256(base))
    assert.deepEqual(new Set(audits), new Set(site.SITE_PUBLISH_AUDIT_COMMANDS))
  })
