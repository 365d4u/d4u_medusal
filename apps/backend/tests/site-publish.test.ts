import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { gzipSync } from 'node:zlib'
import Fastify from 'fastify'
import { S3Client } from '@aws-sdk/client-s3'
import { Pool } from 'pg'
import { bootstrapSite, templateArchive } from '../scripts/site-bootstrap'
import { getMigrationStatus, runMigrations, assertMigrationsCurrent } from '../src/shared/db-migrate'
import { buildAstro, BuildFailure, captureSandbox, templateDir } from '../src/lib/site-publish/builder'
import { cloudflareVersions } from '../src/lib/site-publish/cloudflare-versions'
import { checkGuardrails, GuardrailError, sha256, sitePolicy, unpackArchive } from '../src/lib/site-publish/guardrails'
import { privateArchives, SiteUnavailable } from '../src/lib/site-publish/storage'
import { registerSitePublishRoutes } from '../src/server/admin/site-publish'
import { createRouteMatcher, SITE_PUBLISH_ROUTES } from '../src/server/core/routes-manifest'
import { buildSitePreview } from '../src/worker/tasks/site-build-preview'
import * as site from '../src/shared/contracts/site-publish'

function archive(entries: [string, string | Buffer, string?][]) {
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
const routes = ['src/pages/shop.astro', 'src/pages/search.astro', 'src/pages/product/[handle].astro',
  'src/pages/product-category/[...slug].astro']
const fixed: [string,string][] = [
  ['site-manifest.json', JSON.stringify({ ...sitePolicy, guardrail_version: '1.1.0', site_id: 'd4u-site', worker_name: 'd4u-site' })],
  ...routes.map((file): [string, string] => [file, '<SiteBaseLayout />']),
  ['scripts/site-guardrails.mjs', '// trusted'], ['src/pages/index.astro', '<SiteBaseLayout />'],
]
const base = archive([...fixed, [page, '{"title":"a"}']])
const next = archive([...fixed, [page, '{"title":"b"}']])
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
  assert.ok(violations.some(v => v.rule_code === 'FORBIDDEN_SENSITIVE_ROUTE'))
  const old = unpackArchive(archive([[page, '{}'], ['public/_site/images/a.png', 'a']]))
  const edited = unpackArchive(archive([[page, '{"title":"new"}'], ['public/_site/images/b.png', 'b']]))
  const result = checkGuardrails(old, edited, ['public/_site/images/**','src/content/pages/**'], [])
  assert.deepEqual(result.violations, [])
  assert.deepEqual(result.diff, { added_count: 1, deleted_count: 1, modified_count: 1, files: [
    { path: page, change: 'modified' }, { path: 'public/_site/images/a.png', change: 'deleted' },
    { path: 'public/_site/images/b.png', change: 'added' },
  ] })
})

const cfEnv = {
  CF_ACCOUNT_ID: 'acct', CF_SITE_API_TOKEN: 'secret', CF_SITE_WORKER_NAME: 'd4u-site',
  CF_SITE_MEDUSA_BACKEND_URL: 'https://store.example.test', CF_SITE_MEDUSA_PUBLISHABLE_KEY: 'pk_storefront',
}

test('Cloudflare rejects missing or unsafe storefront settings before contacting the API', async () => {
  let requests = 0
  for (const overrides of [
    { CF_SITE_MEDUSA_BACKEND_URL: undefined }, { CF_SITE_MEDUSA_BACKEND_URL: '  ' },
    { CF_SITE_MEDUSA_PUBLISHABLE_KEY: undefined }, { CF_SITE_MEDUSA_PUBLISHABLE_KEY: '  ' },
    { CF_SITE_MEDUSA_BACKEND_URL: 'https://admin:password@store.example.test' },
    { CF_SITE_MEDUSA_BACKEND_URL: 'https://store.example.test/?token=private' },
    { CF_SITE_MEDUSA_PUBLISHABLE_KEY: 'sk_admin' },
    { CF_SITE_TRACKING_ALLOWED_HOSTS: 'https://www.example.test/?token=private' },
  ]) {
    const client = cloudflareVersions({ ...cfEnv, ...overrides,
      MEDUSA_BACKEND_URL: 'https://internal.example.test', MEDUSA_PUBLISHABLE_KEY: 'pk_unrelated',
    }, async () => { requests++; throw new Error('Unexpected network request') })
    await assert.rejects(client.uploadPreviewVersion(new Map([['index.html', Buffer.from('page')]]),
      new Map([['index.js', Buffer.from('export default {}')]])), SiteUnavailable)
  }
  assert.equal(requests, 0)
})

test('Cloudflare uses scoped bucket tokens, completion JWT, version URL and a separate 100% deployment', async () => {
  const wasm = Buffer.from([0, 97, 115, 109, 255, 128, 0])
  assert.throws(() => cloudflareVersions({}), SiteUnavailable)
  const calls: string[] = []
  const client = cloudflareVersions({ ...cfEnv, CF_SITE_TRACKING_ALLOWED_HOSTS: 'www.example.test,example.test',
    MEDUSA_ADMIN_API_KEY: 'sk_private', CF_SITE_PRIVATE_TOKEN: 'never-forward' },
    async (url, init) => {
      const path = new URL(String(url)).pathname.split('/workers/')[1]
      calls.push(path)
      const ok = (result: object) => Response.json({ success: true, result })
      const body = init!.body
      if (path === 'assets/upload') {
        assert.equal(new Headers(init!.headers).get('authorization'), 'Bearer upload')
        assert.ok(body instanceof FormData)
        const part = [...body.values()][0] as Blob
        const first = calls.filter(call => call === path).length === 1
        assert.equal(await part.text(), Buffer.from(first ? 'page' : 'other').toString('base64'))
        assert.match(part.type, /text\/html/)
        return ok(first ? { jwt: 'complete' } : {})
      }
      assert.equal(new Headers(init!.headers).get('authorization'), 'Bearer secret')
      if (path === 'subdomain') return ok({ subdomain: 'example' })
      if (path === 'scripts/d4u-site/assets-upload-session') {
        const { manifest } = JSON.parse(String(body))
        const { hash, size } = manifest['/lp/index.html']
        assert.equal(size, 4)
        assert.match(hash, /^[a-f0-9]{32}$/)
        return ok({ jwt: 'upload', buckets: [[hash], [manifest['/404.html'].hash]] })
      }
      if (path === 'scripts/d4u-site/versions') {
        assert.ok(body instanceof FormData)
        const part = body.get('metadata')
        assert.ok(part instanceof File)
        assert.equal(part.name, 'metadata.json')
        assert.equal(part.type, 'application/json')
        const meta = JSON.parse(await part.text())
        assert.equal(meta.assets.jwt, 'complete')
        assert.equal(meta.main_module, 'index.js')
        assert.deepEqual(meta.bindings, [
          { type: 'assets', name: 'ASSETS' },
          { type: 'plain_text', name: 'MEDUSA_BACKEND_URL', text: 'https://store.example.test' },
          { type: 'plain_text', name: 'MEDUSA_PUBLISHABLE_KEY', text: 'pk_storefront' },
          { type: 'plain_text', name: 'PUBLIC_TRACKING_ALLOWED_HOSTS', text: 'www.example.test,example.test' },
        ])
        assert.deepEqual(meta.keep_bindings, ['secret_text'])
        assert.doesNotMatch(JSON.stringify(meta), /sk_private|never-forward/)
        assert.deepEqual(meta.compatibility_flags, ['nodejs_compat'])
        for (const name of ['index.js', 'chunks/part.mjs', 'chunks/binary.wasm']) {
          const file = body.get(name)
          assert.ok(file instanceof File)
          assert.equal(file.name, name)
          assert.equal(file.type, name.endsWith('.wasm') ? 'application/wasm' : 'application/javascript+module')
        }
        assert.equal(await (body.get('chunks/part.mjs') as Blob).text(), 'export default "测试"')
        assert.deepEqual(Buffer.from(await (body.get('chunks/binary.wasm') as Blob).arrayBuffer()), wasm)
        return ok({ id: 'a1234567-1234' })
      }
      assert.equal(path, 'scripts/d4u-site/deployments')
      if (init!.method === 'GET') return ok({ deployments: [{ id: 'deploy1', annotations: { 'workers/message': 'intent' },
        versions: [{ version_id: 'a1234567-1234', percentage: 100 }] }] })
      assert.deepEqual(JSON.parse(String(body)), { annotations: { 'workers/message': 'intent' }, strategy: 'percentage', versions: [{ version_id: 'a1234567-1234', percentage: 100 }] })
      return ok({ id: 'deploy1' })
    })
  const preview = await client.uploadPreviewVersion(new Map([
    ['lp/index.html', Buffer.from('page')], ['404.html', Buffer.from('other')],
  ]), new Map([
    ['index.js', Buffer.from('import "./chunks/part.mjs"')], ['chunks/part.mjs', Buffer.from('export default "测试"')],
    ['chunks/binary.wasm', wasm],
  ]))
  assert.equal(preview.preview_url, 'https://a1234567-d4u-site.example.workers.dev/?__no_track=1')
  assert.equal(calls.length, 5)
  assert.equal(await client.deployVersion(preview.cf_version_id, 'intent'), 'deploy1')
  assert.deepEqual(await client.currentDeployment(), { id: 'deploy1', version: preview.cf_version_id, marker: 'intent' })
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

test('Phase 2 accepts all eight UI areas and locks the trusted sources, routes and fonts', () => {
  const changes = (file: string, data = 'ok') => checkGuardrails(new Map(), new Map([[file, Buffer.from(data)]]),
    sitePolicy.editable_paths, sitePolicy.protected_paths).violations
  for (const file of ['src/pages/index.astro', 'src/blocks/hero/Block.tsx', 'src/sections/home/Hero.tsx',
    'src/sections/catalog/Grid.astro', 'src/sections/pdp/Gallery.tsx',
    'src/styles/custom.css', 'public/_site/images/hero.svg', page]) assert.deepEqual(changes(file, '{}'), [])
  for (const file of [...sitePolicy.protected_paths.map(p => p.replace('**', 'file.ts')), 'src/content/pages/sub/nested.json',
    'src/blocks/node_modules/hidden.js', 'wrangler.toml', 'astro.config.ts'])
    assert.ok(changes(file).some(v => v.rule_code === 'PROTECTED_PATH_MODIFIED'), file)
  for (const route of sitePolicy.forbidden_routes) {
    for (const violations of [changes('src/pages' + route + '.astro'), changes('src/pages/index.astro', '<a href="' + route + '">')])
      assert.ok(violations.some(v => v.rule_code === 'FORBIDDEN_SENSITIVE_ROUTE'), route)
  }
})

function sandboxFixture(script: string, timeoutMs = 5000) {
  const child = spawn(process.execPath, ['-e', script], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  return captureSandbox(child, 'astro', timeoutMs)
}

test('sandbox failures reserve space for metadata and both redacted stream tails', async () => {
  await assert.rejects(sandboxFixture(
    'console.log("x".repeat(12000) + "\\nBearer hidden\\nstdout-end");' +
    'console.error("y".repeat(12000) + "\\nCF_SITE_API_TOKEN=hidden\\nstderr-end");process.exitCode=17'
  ), (error: unknown) => {
    assert.ok(error instanceof BuildFailure)
    assert.ok(error.message.length <= 4096)
    assert.match(error.message, /^astro timedOut=false elapsedMs=\d+ exitCode=17 signal=null/)
    assert.match(error.message, /stdout:[\s\S]*stdout-end[\s\S]*stderr:[\s\S]*stderr-end/)
    assert.doesNotMatch(error.message, /hidden/)
    assert.match(error.message, /\[REDACTED\]/)
    return true
  })
  await assert.rejects(sandboxFixture('setInterval(() => {}, 1000)', 100),
    /timedOut=true elapsedMs=\d+ exitCode=null signal=SIGKILL\nstdout:\nstderr:$/)
})

const hasTemplate = existsSync(join(templateDir(), 'node_modules/astro/astro.js'))
test('M3 real isolated SSR build and merged template reports', { skip: !hasTemplate }, async () => {
  const baseline = unpackArchive(templateArchive())
  const edited = new Map(baseline)
  const section = 'src/sections/home/BrandScrollMarquee.astro'
  edited.set(section, Buffer.from(baseline.get(section)!.toString().replace('Lab Setting', 'M3 edit proof')))
  edited.set('src/styles/custom.css', Buffer.from('body { --m3-proof: 12px; }'))
  const check = () => checkGuardrails(baseline, edited, sitePolicy.editable_paths, sitePolicy.protected_paths)
  assert.equal(check().diff.modified_count, 2)
  assert.deepEqual(check().violations, [])
  const { assets, modules } = await buildAstro(edited)
  assert.deepEqual([...modules.keys()], ['index.js'])
  assert.ok([...modules.values()].some(body => body.includes('M3 edit proof')))
  assert.ok(assets.has('404.html') && assets.has('lp/index.html'))
  assert.ok(![...assets.keys()].some(name => name.startsWith('_worker.js') || name === '_routes.json'))
  const calls: string[] = []
  let upload: FormData | undefined
  const cf = cloudflareVersions(cfEnv,
    async (url, init) => {
      calls.push(String(url))
      const ok = (result: object) => Response.json({ success: true, result })
      if (String(url).endsWith('/subdomain')) return ok({ subdomain: 'example' })
      if (String(url).endsWith('/assets-upload-session')) {
        assert.equal(Object.keys(JSON.parse(String(init!.body)).manifest).length, assets.size)
        return ok({ jwt: 'cached', buckets: [] })
      }
      assert.ok(String(url).endsWith('/versions'))
      const form = init!.body as FormData
      upload = await new Response(form).formData()
      const metadata = JSON.parse(await (form.get('metadata') as Blob).text())
      assert.deepEqual(metadata.bindings.map((binding: { name: string }) => binding.name),
        ['ASSETS', 'MEDUSA_BACKEND_URL', 'MEDUSA_PUBLISHABLE_KEY'])
      for (const path of modules.keys()) assert.ok(form.has(path), path)
      return ok({ id: '12345678-abcd' })
    })
  await cf.uploadPreviewVersion(assets, modules)
  assert.equal(calls.length, 3)
  assert.ok(upload)
  assert.deepEqual([...upload.keys()], ['metadata', 'index.js'])
  const meta = JSON.parse(await (upload.get('metadata') as Blob).text())
  const entry = upload.get(meta.main_module)
  assert.ok(entry instanceof File)
  assert.equal(entry.name, 'index.js')
  assert.equal(entry.type, 'application/javascript+module')
  assert.deepEqual(Buffer.from(await entry.arrayBuffer()), modules.get('index.js'))
  // Use the template's locked Workers runtime, with no live storefront requests.
  const { Miniflare } = require(join(templateDir(), 'node_modules/miniflare'))
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'd4u-site', compatibilityDate: meta.compatibility_date, compatibilityFlags: meta.compatibility_flags,
    manifest: { mainModule: meta.main_module, modules: { [entry.name]: { type: 'esm', contents: await entry.text() } } },
  } }] })
  try {
    const response = await runtime.dispatchFetch('https://preview.workers.dev/?__no_track=1')
    const html = await response.text()
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control') ?? '', /s-maxage=60/)
    assert.ok(html.startsWith('<!DOCTYPE html>') && html.endsWith('</html>'), html.slice(0, 100))
    assert.ok(html.includes('M3 edit proof'))
  } finally {
    await runtime.dispose()
  }
  edited.delete('src/kit/SiteBaseLayout.astro')
  edited.set('scripts/site-guardrails.mjs', Buffer.from('throw Error("untrusted")'))
  edited.set('src/pages/checkout.astro', Buffer.from('forbidden'))
  edited.set('src/styles/custom.css', Buffer.from('div { backdrop-filter: blur(10px) }'))
  edited.set(section, Buffer.from('import "@d4u/contracts"'))
  await assert.rejects(buildAstro(edited, templateDir(), check().violations), (error: unknown) => {
    assert.ok(error instanceof GuardrailError)
    for (const rule of ['PROTECTED_PATH_MODIFIED','FORBIDDEN_SENSITIVE_ROUTE','FORBIDDEN_BACKDROP_BLUR','INVALID_CROSS_REPO_IMPORT'])
      assert.ok(error.violations.some(v => v.rule_code === rule), rule)
    assert.ok(error.violations.some(v => v.rule_code === 'INVALID_CROSS_REPO_IMPORT' && v.fix_hint && v.line))
    return true
  })
  assert.deepEqual(unpackArchive(templateArchive()), baseline)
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
  const phase2 = readFileSync(join(migrations.dir, '20270102112500_site_phase2_guardrails.sql'), 'utf8')
  const policy = async () => (await pool.query(`SELECT guardrail_version, editable_paths_json, protected_paths_json
    FROM public.d4u_site_state WHERE site_key = 'default'`)).rows[0]
  const expected = { guardrail_version: '1.1.0', editable_paths_json: sitePolicy.editable_paths,
    protected_paths_json: sitePolicy.protected_paths }
  assert.deepEqual(await policy(), expected)
  await pool.query(`UPDATE public.d4u_site_state SET guardrail_version='1.0.0',
    editable_paths_json='[]', protected_paths_json='[]' WHERE site_key='default'`)
  for (let i = 0; i < 2; i++) {
    await pool.query(phase2)
    assert.deepEqual(await policy(), expected)
  }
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
    let active = { id: 'initial', version: 'cf-live', marker: 'initial' }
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
      currentDeployment: async () => active,
      deploy: async (id, marker) => {
        if (rejectDeploy) throw new SiteUnavailable('Cloudflare failure')
        deployments.push(id)
        active = { id: 'deployment-' + deployments.length, version: id, marker }
        return active.id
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
    const upload = { base_version: 0, sha256: sha256(next), file_count: unpackArchive(next).size, size_bytes: next.length }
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
    const storage = (candidate = next) => ({
      read: async (key: string) => key === baselineKey ? base : candidate,
      snapshot: async (_key: string, body: Buffer) => { assert.deepEqual(body, candidate) },
    })
    const build = async (preview_id: string, candidate = next) => buildSitePreview(pool, { preview_id }, {
      storage: () => storage(candidate), build: async (_files, _template, _violations, onBuild) => {
        await onBuild?.()
        return { assets: new Map(), modules: new Map(), tail: 'ok' }
      },
      upload: async () => ({ preview_url: 'https://preview.example/?__no_track=1', cf_version_id: 'cf-next' }),
    })
    await build(first.preview_id)
    const detail = await call('previews/' + first.preview_id)
    assert.equal(detail.status, 'ready')
    assert.equal(detail.stage, 'cf_deploy')
    assert.equal(detail.actor_mode, 'ai_assisted')
    assert.equal(detail.diff_summary.modified_count, 1)
    const edited = unpackArchive(base)
    for (const route of routes) edited.set(route, Buffer.from('<main>Changed</main>'))
    const candidate = archive([...edited])
    const digest = sha256(candidate)
    const ticket = await call(issue, { ...upload, sha256: digest, size_bytes: candidate.length })
    const blocked = await call('previews', { ...request, upload_id: ticket.upload_id, sha256: digest })
    await build(blocked.preview_id, candidate)
    const denial = await call('publish', publish(blocked.preview_id), 422)
    assert.equal(denial.code, 'SITE_GUARDRAIL_FAILED')
    assert.deepEqual(denial.details.violations.map(({ file, rule_code }: site.SiteGuardrailViolation) => [file, rule_code]),
      routes.map(file => [file, 'PROTECTED_PATH_MODIFIED']))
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
    const timeout = await create()
    await buildSitePreview(pool, { preview_id: timeout }, { storage, build: async () => {
      await sandboxFixture('setInterval(() => {}, 1000)', 100)
      assert.fail('expected the sandbox timeout')
    } })
    const timedOut = await call('previews/' + timeout)
    assert.equal(timedOut.status, 'failed')
    assert.match(timedOut.build_log_tail, /^astro timedOut=true elapsedMs=\d+ exitCode=null signal=SIGKILL/)
    if (hasTemplate) {
      const snapshot = templateArchive()
      const invalid = unpackArchive(snapshot)
      invalid.set('src/pages/checkout.astro', Buffer.from('forbidden'))
      invalid.set('src/styles/custom.css', Buffer.from('.invalid { backdrop-filter: blur(2px); }'))
      invalid.set('src/kit/SiteBaseLayout.astro', Buffer.from('overwrite'))
      invalid.set('src/blocks/extra.ts', Buffer.from('import "@d4u/contracts"'))
      const tar = archive([...invalid])
      const ticket = await call(issue, { ...upload, file_count: invalid.size, size_bytes: tar.length, sha256: sha256(tar) })
      const blocked = await call('previews', { ...request, upload_id: ticket.upload_id, sha256: sha256(tar) })
      await buildSitePreview(pool, { preview_id: blocked.preview_id }, { storage: () => ({
        read: async key => key === baselineKey ? snapshot : tar, snapshot: async () => assert.fail('unexpected upload'),
      }) })
      const check = await call('previews/' + blocked.preview_id)
      assert.equal(check.stage, 'guardrail_check')
      assert.equal(check.status, 'failed')
      const denial = await call('publish', publish(blocked.preview_id), 422)
      assert.deepEqual(denial.details.violations, check.violations)
      for (const rule of ['PROTECTED_PATH_MODIFIED', 'FORBIDDEN_SENSITIVE_ROUTE', 'FORBIDDEN_BACKDROP_BLUR', 'INVALID_CROSS_REPO_IMPORT'])
        assert.ok(check.violations.some((v: site.SiteGuardrailViolation) => v.rule_code === rule))
    }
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
    // Fail at COMMIT after the external service has returned a deployment ID.
    await pool.query(`CREATE FUNCTION fail_commit() RETURNS trigger LANGUAGE plpgsql AS $fault$
      BEGIN RAISE EXCEPTION 'simulated deferred failure'; END $fault$;
      CREATE CONSTRAINT TRIGGER fail_site_commit AFTER INSERT ON d4u_site_release
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fail_commit()`)
    const uncertain = await call(decision(a.approval_id), approve, 503, 'approval', true)
    assert.equal(uncertain.details.cf_deployment_id, 'deployment-1')
    assert.equal((await call('status')).current_version, 0)
    await call(decision(b.approval_id), approve, 409, 'approval', true)
    await call(decision(b.approval_id), approve, 503, 'approval2', true)
    await pool.query('ALTER TABLE d4u_site_release DISABLE TRIGGER fail_site_commit')
    await pool.query("UPDATE d4u_site_preview SET expires_at=now()-interval '1 second' WHERE preview_id=$1", [first.preview_id])
    const [winner, concurrent] = await Promise.all([
      call(decision(a.approval_id), approve, 200, 'approval', true),
      call(decision(a.approval_id), approve, 200, 'approval', true),
    ])
    assert.deepEqual(winner, concurrent)
    assert.equal(winner.release_id, uncertain.details.release_id)
    const loser = await call(decision(b.approval_id), approve, 409, 'approval2', true)
    assert.equal(winner.version, 1)
    assert.equal(loser.code, 'SITE_VERSION_CONFLICT')
    assert.equal(loser.details.current_version, 1)
    assert.deepEqual(await call(decision(winner.approval_id), approve, 200, 'approval', true), winner)
    const rollback = { expected_current_version: 1, target_release_id: live, reason: 'Restore' }
    await call('rollback', rollback, 403)
    await pool.query('ALTER TABLE d4u_site_release ENABLE TRIGGER fail_site_commit')
    const uncertainRollback = await call('rollback', rollback, 503, 'restore', true)
    assert.equal(uncertainRollback.details.cf_deployment_id, 'deployment-2')
    await pool.query('ALTER TABLE d4u_site_release DISABLE TRIGGER fail_site_commit')
    // Simulate a crash before persisting the optional receipt. The durable marker is sufficient.
    await pool.query("UPDATE d4u_site_idempotency SET response_body_json=response_body_json-'receipt' WHERE response_status=202")
    const [restored, replay] = await Promise.all([call('rollback', rollback, 200, 'restore', true),
      call('rollback', rollback, 200, 'restore', true)])
    assert.deepEqual(restored, replay)
    assert.equal(restored.release_id, uncertainRollback.details.release_id)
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
    const rows = await pool.query('SELECT cf_deployment_id FROM d4u_site_release WHERE version>0 ORDER BY version')
    assert.deepEqual(rows.rows.map(row => row.cf_deployment_id), ['deployment-1', 'deployment-2'])
    assert.equal((await pool.query('SELECT * FROM d4u_site_idempotency WHERE response_status=202')).rowCount, 0)
    assert.deepEqual(new Set(audits), new Set(site.SITE_PUBLISH_AUDIT_COMMANDS))
  })
