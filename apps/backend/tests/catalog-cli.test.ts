import { EventEmitter } from 'node:events'
import { staffAudit } from '../src/lib/staff-audit'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { GET as getBanners, POST as saveBanners } from '../src/api/admin/catalog-cli/banners/route'
import { POST as prepareBanner } from '../src/api/admin/catalog-cli/banners/media/prepare/route'
import { POST as completeBanner } from '../src/api/admin/catalog-cli/banners/media/complete/route'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test, type TestContext } from 'node:test'
import HighCustomPinsService from '../src/modules/high-custom-pins/service'
import { Migration20261226077300 } from '../src/modules/high-custom-pins/migrations/Migration20261226077300'
import { Migration20261223054600 } from '../src/modules/staff-iam/migrations/Migration20261223054600'
import { pinsRoute } from '../src/lib/catalog-cli/high-custom-pins'
import { createHmac, createHash } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { Migration20261214150000 as Initial } from '../src/modules/staff-iam/migrations/Migration20261214150000'
import { Migration20261214210000 as Lifetime } from '../src/modules/staff-iam/migrations/Migration20261214210000'
import { Migration20261216210000 as Console } from '../src/modules/staff-iam/migrations/Migration20261216210000'
import { Migration20261220180000 as Directory } from '../src/modules/staff-iam/migrations/Migration20261220180000'
import { database, sha256 } from '../src/modules/payment-shared/security'
import { D4U_CLI_LATEST_VERSION } from '../src/shared/contracts'
import { iamConfig } from '../src/modules/staff-iam/config'
import { iamClient } from '../src/modules/staff-iam/client'
import { cliBearer } from '../src/modules/staff-iam/cli'
import { randomToken, seal, validateSession } from '../src/modules/staff-iam/sessions'
import { revoke } from '../src/modules/staff-iam/store'
import { POST as startCli } from '../src/api/auth/staff/iam/cli/start/route'
import { POST as pollCli } from '../src/api/auth/staff/iam/cli/poll/route'
import { POST as logoutCli } from '../src/api/auth/staff/iam/cli/logout/route'
import { GET as start } from '../src/api/auth/staff/iam/start/route'
import { GET as callback } from '../src/api/auth/staff/iam/callback/route'
import { CopyObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'
import middlewares from '../src/api/middlewares'
import { catalogAccess, cliActor, requireCliStaffAuth } from '../src/lib/catalog-cli/auth'
import { flows } from '../src/lib/catalog-cli/variants'
import { authenticateStaffIam } from '../src/modules/staff-iam/http'
import { adminIntegrationAccess } from '../src/lib/crm-integration-auth'
import { GET as whoami } from '../src/api/admin/catalog-cli/whoami/route'
import { GET as taxonomy } from '../src/api/admin/catalog-cli/taxonomy/route'
import { POST as prepare } from '../src/api/admin/catalog-cli/media/prepare/route'
import { POST as complete } from '../src/api/admin/catalog-cli/media/complete/route'
import { POST as upsert } from '../src/api/admin/catalog-cli/products/upsert/route'
import { POST as publish } from '../src/api/admin/catalog-cli/products/publish/route'
import { GET as productsList } from '../src/api/admin/catalog-cli/products/list/route'
import { GET as status } from '../src/api/admin/catalog-cli/products/status/route'

import { POST as reviewsMediaPrepare } from '../src/api/admin/catalog-cli/reviews/media/prepare/route'
import { POST as reviewsMediaComplete } from '../src/api/admin/catalog-cli/reviews/media/complete/route'
import { GET as reviewsList } from '../src/api/admin/catalog-cli/reviews/list/route'
import { GET as reviewsStatus } from '../src/api/admin/catalog-cli/reviews/status/route'
import { POST as reviewsUpsert } from '../src/api/admin/catalog-cli/reviews/upsert/route'
import { POST as reviewsPolicy } from '../src/api/admin/catalog-cli/reviews/policy/route'
import { POST as reviewsModerate } from '../src/api/admin/catalog-cli/reviews/moderate/route'
import { POST as dailyMediaPrepare } from '../src/api/admin/catalog-cli/daily/media/prepare/route'
import { POST as dailyMediaComplete } from '../src/api/admin/catalog-cli/daily/media/complete/route'
import { GET as dailyList } from '../src/api/admin/catalog-cli/daily/list/route'
import { GET as dailyStatus } from '../src/api/admin/catalog-cli/daily/status/route'
import { POST as dailyUpsert } from '../src/api/admin/catalog-cli/daily/upsert/route'
import { POST as dailyPublish } from '../src/api/admin/catalog-cli/daily/publish/route'
import { POST as dailyUnpublish } from '../src/api/admin/catalog-cli/daily/unpublish/route'
import { GET as legacy } from '../src/api/store/legacy/route'
import { contentRecord, validAdminMediaUrl } from '../src/lib/store-management'

const example = (name: string) => JSON.parse(readFileSync(join(__dirname, '../../../packages/cli/examples', name, 'product.json'), 'utf8'))
const ring = example('standard-ring'), pendant = example('custom-pendant')
const routes = { whoami, taxonomy, 'media/prepare': prepare, 'media/complete': complete,
  'products/upsert': upsert, 'products/publish': publish, 'products/status': status, 'products/list': productsList,
  'reviews/media/prepare': reviewsMediaPrepare,
  'reviews/media/complete': reviewsMediaComplete,
  'reviews/list': reviewsList,
  'reviews/status': reviewsStatus,
  'reviews/upsert': reviewsUpsert,
  'reviews/moderate': reviewsModerate,
  'reviews/policy': reviewsPolicy,
  'daily/media/prepare': dailyMediaPrepare,
  'daily/media/complete': dailyMediaComplete,
  'daily/list': dailyList,
  'daily/status': dailyStatus,
  'daily/upsert': dailyUpsert,
  'daily/publish': dailyPublish,
  'daily/unpublish': dailyUnpublish,
}

const env = {
  NODE_ENV: 'test', BUSINESS_ENVIRONMENT: 'test', COOKIE_SECRET: 'fixture-cookie', MEDUSA_MEDIA_PROVIDER: 'r2',
  STAFF_IAM_TOKEN_ENCRYPTION_KEY: 'test-only-catalog-cli-iam-encryption-key',
  R2_ENDPOINT: 'https://' + '0'.repeat(32) + '.r2.cloudflarestorage.com', R2_BUCKET: 'test-direct',
  R2_ACCESS_KEY_ID: 'fixture', R2_SECRET_ACCESS_KEY: 'fixture', DATABASE_URL: 'postgres://local-catalog-cli-fixture',
  STAFF_IAM_ENABLED: 'true', STAFF_IAM_UPSTREAM_APP_ID: 'app', IAM_ISSUER: 'https://iam.test/auth',
  IAM_CLIENT_ID: 'ops', IAM_CLIENT_SECRET: 'fixture', IAM_SCOPES: 'openid profile',
  IAM_RESOURCE: 'https://backend.test/resource', IAM_INTERNAL_RESOURCE: 'https://iam.test/internal',
  IAM_REDIRECT_URI: 'https://backend.test/auth/staff/iam/callback',
}
const config = iamConfig(env)
const pg = new PGlite()
const sid = randomToken(), other = randomToken()
const one = cliBearer(config, sid), two = cliBearer(config, other)
before(async () => {
  await pg.exec(`CREATE TABLE d4u_content_record (id text PRIMARY KEY, key text, payload jsonb,
    created_at timestamptz, updated_at timestamptz, deleted_at timestamptz);
    CREATE UNIQUE INDEX active_content ON d4u_content_record(key) WHERE deleted_at IS NULL`)
  await pg.exec(`CREATE TABLE "user"(id text PRIMARY KEY,email text,metadata jsonb,deleted_at timestamptz,
    first_name text,last_name text,avatar_url text,created_at timestamptz,updated_at timestamptz)`)
  for (const Migration of [Initial, Lifetime, Console, Directory]) {
    const migration = new Migration(null!, null!)
    await migration.up()
    for (const sql of migration.getQueries()) await pg.query(String(sql))
  }
  await pg.exec(`INSERT INTO d4u_staff_directory_state(upstream_provider,upstream_app_id,directory_fresh,last_trusted_at)
    VALUES ('feishu','app',true,now());
    INSERT INTO d4u_staff_directory_department VALUES
      ('feishu','app','parent','Operations',null,0,1), ('feishu','app','child','Catalog','parent',1,1);
    INSERT INTO d4u_staff_directory_employee(upstream_provider,upstream_app_id,open_id,name,listed,memberships_known)
      VALUES ('feishu','app','open-employee','Lin',true,true);
    INSERT INTO d4u_staff_directory_membership VALUES ('feishu','app','open-employee','child');
    INSERT INTO d4u_staff_role VALUES ('feishu','app','manager','Products','');
    INSERT INTO d4u_staff_role_subject VALUES ('feishu','app','manager','department','parent');
    INSERT INTO d4u_staff_role_permission VALUES ('feishu','app','manager','products');
    INSERT INTO d4u_staff_direct_grant VALUES ('feishu','app','open-employee',false,'{orders}')`)
  for (const [id, name, secret] of [['alice','Alice',sid], ['bob','Bob',other]]) {
    await pg.query('INSERT INTO "user"(id,email) VALUES($1,$2)', [id, id+'@staff.test'])
    await pg.query(`INSERT INTO d4u_staff_directory_employee(upstream_provider,upstream_app_id,open_id,name,listed)
      VALUES ('feishu','app',$1,$2,true)`, [id,name])
    await pg.query("INSERT INTO d4u_staff_direct_grant VALUES ('feishu','app',$1,false,'{products}')", [id])
    await pg.query(`INSERT INTO d4u_staff_iam_binding
      (id,issuer,subject,user_id,upstream_provider,upstream_app_id,upstream_subject,display_name)
      VALUES ($1,$2,$1,$1,'feishu','app',$1,$1)`, [id, config.issuer])
    await pg.query(`INSERT INTO d4u_staff_iam_session
      (id,session_token_hash,issuer,subject,iam_session_id,client_id,user_id,access_token_enc,scopes_json,expires_at)
      VALUES ($1,$2,$3,$1,$1,'ops',$1,$4,'[]',now()+interval '1 hour')`,
      [id,sha256(secret),config.issuer,seal(config.key,'session:'+id,id)])
  }
})
after(() => pg.close())

function setup(t: TestContext, active: { id: string; name: string }[] = [], catalog?: any) {
  const original = process.env
  process.env = { ...env }
  t.after(() => { process.env = original })
  const db = database(env.DATABASE_URL)
  t.mock.method(db, 'query', async (sql: string, params: any[]) => {
    if (catalog) {
      if (sql.includes("'inventory_items',ARRAY")) {
        const filters = { [sql.includes('p.handle=ANY') ? 'handle' : 'id']: params[0] }
        return { rows: catalog.query.graph({entity:'product', filters}).data }
      }
      if (sql.includes('FROM price p')) {
        return { rows: catalog.pricing.calculatePrices({id:params[0]})
          .filter(p => p.calculated_amount != null)
          .map(p => ({price_set_id:p.id, id:p.id, amount:p.calculated_amount, currency_code:'usd'})) }
      }
      if (sql.includes('FROM store s')) return { rows: [{ id: 'loc', name: 'Warehouse' }] }
      if (sql.startsWith('SELECT id,name,handle,parent_category_id')) return { rows: catalog.product.listProductCategories() }
      if (sql.startsWith('SELECT id,value FROM product_tag')) return { rows: catalog.product.listProductTags() }
      if (sql.startsWith('SELECT id,title,handle FROM product_collection')) return { rows: catalog.product.listProductCollections() }
    }
    if (sql.includes('FROM sales_channel')) return { rows: active }
    if (sql.includes('FROM region ')) return { rows: [{ id: 'reg', currency_code: 'usd' }] }
    if (sql.includes('high_custom') && !sql.includes('d4u_high_custom_pin_')) return { rows: [] }
    return pg.query(sql, params)
  })
  t.mock.method(db, 'connect', async () => ({ query: pg.query.bind(pg), release() {} }))
}

function response() {
  return { code: 200, data: undefined as any, cookies: {} as Record<string,string>, headers: {} as Record<string,string>,
    setHeader(key: string, value: string) { this.headers[key.toLowerCase()] = value },
    cookie(key: string, value: string) { this.cookies[key] = value }, clearCookie() {},
    status(n: number) { this.code = n; return this }, type() { return this },
    send(data: any) { this.data = data }, json(data: any) { this.data = data; return this },
    redirect(n: number, url: string) { this.code = n; this.data = url } }
}

async function call(path: keyof typeof routes, body: any = {}, scope: any = {}, token = one, version: string | null = '0.13.0') {
  const req: any = { originalUrl: '/admin/catalog-cli/' + path, scope, body, query: body,
    method: ['whoami','taxonomy','products/list','products/status','reviews/list','daily/list','reviews/status','daily/status'].includes(path) ? 'GET' : 'POST',
    get: (name: string) => name.toLowerCase() === 'x-d4u-cli-version' ? version ?? undefined :
      name === 'Authorization' && token ? 'Bearer ' + token : undefined }
  const res = response()
  let allowed = false
  await requireCliStaffAuth(req, res as any, () => catalogAccess(req, res as any, () => { allowed = true }))
  if (allowed) await routes[path](req, res as any)
  assert.equal(req.auth_context, undefined)
  return res
}

test('catalog rejects old or missing versions before IAM and reports the configured release policy', async t => {
  setup(t)
  for (const version of [null, '0.1.0', '0.2.0', '0.8.0', '0.9.0', '0.10.0', '0.11.0', '0.12.0', 'v0.13.0', '1.0.0-pre']) {
    const res = await call('whoami', {}, {}, '', version)
    assert.equal(res.code, 426)
    assert.deepEqual(res.data, {
      code: 'CLI_UPGRADE_REQUIRED', current_version: version, min_version: '0.13.0', latest_version: D4U_CLI_LATEST_VERSION,
      message: '当前 d4u CLI 版本过低（需 >= 0.13.0），请先运行 d4u upgrade 升级后再继续操作。', upgrade_command: 'd4u upgrade',
    })
  }
  process.env.D4U_CLI_MIN_VERSION = '0.7.0'
  assert.equal((await call('whoami',{}, {},one,'0.8.0')).code,426)
  process.env.D4U_CLI_LATEST_VERSION = '0.14.0'
  const allowed = await call('whoami')
  assert.equal(allowed.code, 200)
  assert.equal(allowed.headers['x-d4u-cli-min-version'], '0.13.0')
  assert.equal(allowed.headers['x-d4u-cli-latest-version'], '0.14.0')
  process.env.D4U_CLI_MIN_VERSION = '0.14.0'
  assert.equal((await call('products/upsert')).code, 426)
  assert.equal((await call('whoami', {}, {}, one, '0.14.0')).code, 200)
  process.env.D4U_CLI_MIN_VERSION = D4U_CLI_LATEST_VERSION
  const previous = await call('whoami', {}, {}, one, '0.16.0')
  assert.equal(previous.code, 426)
  assert.equal(previous.data.min_version, D4U_CLI_LATEST_VERSION)
  assert.equal((await call('whoami', {}, {}, one, D4U_CLI_LATEST_VERSION)).code, 200)
})

test('CLI PKCE login, single-use handoff, local inherited RBAC, session isolation and logout', async t => {
  setup(t)
  const client = iamClient(config)
  const scope = { resolve: () => assert.fail('IAM uses the local PG user table') }
  const staffId = 'user_iam_' + sha256(JSON.stringify([config.issuer,'feishu','app','open-employee']))
  let challenge = ''
  t.mock.method(client, 'discover', async () => ({ authorization_endpoint: 'https://iam.test/authorize' }))
  t.mock.method(client, 'exchange', async (code: string, verifier: string) => {
    assert.equal(code, 'fixture-code')
    assert.equal(createHash('sha256').update(verifier).digest('base64url'), challenge)
    return { access_token: 'upstream-only', expires_in: 3600 }
  })
  const validate = t.mock.method(client, 'validate', async () => ({
    user: { name: 'Lin' }, upstreamIdentity: { provider: 'feishu', subject: 'open-employee' },
    expiresAt: new Date(Date.now() + 3600000).toISOString(), clientId: config.clientId,
    subject: 'subject', scopes: [], sessionId: 'iam-session',
  }))
  async function request(handler: any, body = {}, query = {}, cookies = {}, token = '') {
    const res = response()
    await handler({ scope, body, query, cookies, headers: {}, get: () => 'Bearer ' + token }, res)
    return res
  }
  const poll = async (tx: any) => (await request(pollCli, tx)).data
  async function begin() {
    const tx = (await request(startCli)).data
    assert.equal(tx.expires_in, 300)
    assert.equal(tx.authorize_url, config.appOrigin + '/auth/staff/iam/start?client=cli&cli_tx=' + tx.poll_id)
    assert.deepEqual(await poll(tx), { status: 'pending' })
    const query = Object.fromEntries(new URL(tx.authorize_url).searchParams)
    const started = await request(start, {}, query)
    assert.equal(started.code, 302)
    assert.equal((await request(start, {}, query)).code, 400)
    const params = new URL(started.data).searchParams
    assert.equal(params.get('redirect_uri'), config.redirect)
    assert.equal(params.get('code_challenge_method'), 'S256')
    challenge = params.get('code_challenge')!
    const callbackQuery = { state: params.get('state'), code: 'fixture-code' }
    assert.equal((await request(callback, {}, callbackQuery)).code, 400)
    const finish = () => request(callback, {}, callbackQuery, started.cookies)
    return { tx, finish }
  }
  const { tx, finish } = await begin()
  const page = await finish()
  assert.equal(page.code, 200)
  assert.match(page.data, /CLI 登录成功/)
  assert.deepEqual(page.cookies, {})
  assert.ok(!page.data.includes(tx.poll_secret) && !page.data.includes('upstream-only'))
  assert.equal((await finish()).code, 400)
  assert.equal((await poll({ ...tx, poll_secret: randomToken() })).status, 'expired')
  const pair = await Promise.all([poll(tx),poll(tx)])
  assert.deepEqual(pair.map(x => x.status).sort(), ['approved','expired'])
  const { access_token: token, user, expires_at } = pair.find(x => x.status === 'approved')
  assert.ok(Date.parse(expires_at) > Date.now())
  assert.deepEqual(user, { user_id: staffId, open_id: 'open-employee', name: 'Lin', department_names: ['Catalog'],
    is_super_admin: false, permissions: ['orders','products','catalog-read'], cli_domains: ['catalog','daily'] })
  assert.equal(await validateSession(config, token, false, true), null)
  const me = () => call('whoami', {}, {}, token)
  assert.deepEqual((await me()).data.cli_domains, ['catalog','daily'])
  assert.equal((await call('products/publish', {}, {}, token)).code, 403)
  await pg.exec('DELETE FROM d4u_staff_role_permission')
  assert.deepEqual((await me()).data.cli_domains, [])
  for (const path of Object.keys(routes) as (keyof typeof routes)[]) if (path !== 'whoami') {
    const denied = await call(path, {}, {}, token)
    assert.equal(denied.code, 403)
    assert.equal(denied.data.permission, path.startsWith('reviews/') ? 'reviews' :
      path==='products/publish' ? 'products and products-publish' : 'products')
  }
  await pg.exec("UPDATE d4u_staff_direct_grant SET is_super_admin=true WHERE open_id='open-employee'")
  assert.equal((await me()).data.is_super_admin, true)
  assert.equal((await call('products/publish', {}, {}, token)).code, 400)
  await pg.exec("UPDATE d4u_staff_directory_employee SET listed=false,departed=true WHERE open_id='open-employee'")
  assert.equal((await me()).code, 401)
  const denied = await begin()
  assert.match((await denied.finish()).data, /登录失败/)
  assert.equal((await poll(denied.tx)).status, 'failed')
  assert.equal((await poll(denied.tx)).status, 'expired')
  await pg.exec("UPDATE d4u_staff_directory_employee SET listed=true,departed=false WHERE open_id='open-employee'")
  assert.equal((await me()).code, 200)
  assert.equal(validate.mock.callCount(), 2)
  await pg.exec("UPDATE d4u_staff_direct_grant SET is_super_admin=false,permissions='{}' WHERE open_id='open-employee'")
  const second = await begin()
  await second.finish()
  const handoff = await poll(second.tx)
  assert.deepEqual(handoff.user.cli_domains, [])
  const another = handoff.access_token
  assert.equal((await request(logoutCli, {}, {}, {}, sid)).code, 401)
  assert.equal((await request(logoutCli, {}, {}, {}, token)).data.logged_out, true)
  assert.equal((await me()).code, 401)
  assert.equal((await call('whoami', {}, {}, another)).code, 200)
  await revoke(config.issuer, 'iam-session', 'push')
  assert.equal((await call('whoami', {}, {}, another)).code, 401)
})

test('no browser SID, invalid signatures, expired sessions or disabled IAM', async t => {
  setup(t)
  for (const token of ['',sid,'invalid',one.slice(0,-1) + (one.endsWith('a') ? 'b' : 'a')])
    assert.equal((await call('whoami', {}, {}, token)).code, 401)
  assert.equal((await call('whoami')).data.user_id, 'alice')
  await pg.exec("UPDATE d4u_staff_iam_session SET expires_at=now() WHERE id='alice'")
  assert.equal((await call('whoami')).code, 401)
  await pg.exec("UPDATE d4u_staff_iam_session SET expires_at=now()+interval '1 hour' WHERE id='alice'")
  process.env.STAFF_IAM_ENABLED = 'false'
  assert.equal((await call('whoami')).code, 401)
})

test('login expires after five minutes, callback failure is consumable for only two minutes', async t => {
  setup(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  t.mock.method(iamClient(config), 'discover', async () => ({ authorization_endpoint: 'https://iam.test/authorize' }))
  async function request(handler: any, body = {}, query = {}, cookies = {}) {
    const res = response()
    await handler({ headers: {}, body, query, cookies }, res)
    return res
  }
  const tx = (await request(startCli)).data
  now += 300000
  assert.equal((await request(pollCli, tx)).data.status, 'expired')
  assert.equal((await request(start, {}, { client: 'cli', cli_tx: tx.poll_id })).code, 400)
  const pending = (await request(startCli)).data
  const flow = await request(start, {}, { client: 'cli', cli_tx: pending.poll_id })
  const state = new URL(flow.data).searchParams.get('state')
  const page = await request(callback, {}, { state, error: 'access_denied' }, flow.cookies)
  assert.equal(page.code, 400)
  now += 120000
  assert.equal((await request(pollCli, pending)).data.status, 'expired')
})

test('catalog principal stays isolated and other admin routes retain both staff guards', () => {
  const config = middlewares.routes!
  const staff = config.find(r => r.matcher instanceof RegExp && r.matcher.test('/admin/orders/123') && r.middlewares?.includes(authenticateStaffIam))!
  assert.deepEqual(staff.middlewares, [authenticateStaffIam, adminIntegrationAccess])
  assert.deepEqual(config.filter(r => r.middlewares?.includes(catalogAccess)).map(r => r.matcher), ['/admin/catalog-cli/*'])
  assert.deepEqual(config.filter(r => r.middlewares?.includes(requireCliStaffAuth)).map(r => r.matcher), ['/admin/catalog-cli/*'])
  assert.deepEqual(config.find(r => r.matcher === '/admin/catalog-cli/*')?.middlewares, [requireCliStaffAuth, catalogAccess])
  assert.equal((staff.matcher as RegExp).test('/admin/catalog-cli/whoami'), false)
  for (const path of ['orders','customers','payment-bills','invoices','staff','staff-access','settings','products','catalog-cli-other']) {
    const originalUrl = '/admin/' + path + '/123'
    assert.match(originalUrl, staff.matcher as RegExp)
    const req: any = { originalUrl, get: () => one }
    const res: any = { setHeader() {}, status(n: number) { assert.equal(n, 403); return this }, json() {} }
    catalogAccess(req, res, () => assert.fail('catalog actor escaped scope'))
    assert.equal(cliActor(req), undefined)
  }
})

for (const kind of ['image','video']) test(kind + ' signed 300s PUT, actor binding, magic bytes and immutable copy', async t => {
  setup(t)
  const type = kind === 'image' ? 'image/webp' : 'video/mp4'
  const data = { kind, content_type: type, filename: 'file.webp', content_length: 64 }
  const signed = (await call('media/prepare', data)).data
  assert.equal(new URL(signed.upload_url).searchParams.get('X-Amz-Expires'), '300')
  const ticket = { kind, upload_ticket: signed.upload_ticket }
  const claims = JSON.parse(Buffer.from(ticket.upload_ticket.split('.')[0], 'base64url').toString())
  if (kind === 'image') assert.equal(claims.actor_id, 'catalog-cli:alice')
  const replay = await call('media/complete', ticket, {}, two)
  assert.equal(replay.code, kind === 'image' ? 403 : 400)
  let valid = false, copies = 0
  t.mock.method(S3Client.prototype, 'send', async (cmd: any) => {
    const file = { ContentLength: 64, ContentType: type, ETag: '"etag"' }
    if (cmd instanceof HeadObjectCommand) {
      if (!cmd.input.Key?.includes('pending-')) throw { $metadata: { httpStatusCode: 404 } }
      return file
    }
    if (cmd instanceof GetObjectCommand) {
      const bytes = Buffer.alloc(kind === 'image' ? 32 : 12)
      assert.equal(cmd.input.Range, 'bytes=0-' + (bytes.length - 1))
      if (valid) bytes.write(kind === 'image' ? 'RIFF....WEBP' : '....ftypisom')
      return { ...file, ContentLength: bytes.length, ContentRange: 'bytes 0-' + (bytes.length - 1) + '/64',
        Body: { transformToByteArray: async () => bytes } }
    }
    if (cmd instanceof CopyObjectCommand) {
      assert.match(cmd.input.CacheControl!, /31536000, immutable/)
      assert.equal(cmd.input.CopySourceIfMatch, file.ETag)
      copies++
    }
    return {}
  })
  assert.equal((await call('media/complete', ticket)).code, 400)
  assert.equal(copies, 0)
  valid = true
  const result = await call('media/complete', { kind, upload_ticket: (await call('media/prepare', data)).data.upload_ticket })
  assert.equal(result.code, 200)
  assert.match(result.data.url, /^https:\/\/img\.3654u\.top\/test_c365\/medusa\//)
  assert.equal(copies, 1)
})

function catalog(t: TestContext) {
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:404}))
  const products: any[] = [], lists: any[] = [], logs: string[] = []
  const specs = new Map(), levels = new Map(), prices = new Map()
  const channel = { id: 'sc_1', name: '365D4U Storefront' }
  const active = [channel]
  function update(id: string, data: any) {
    const p = products.find(row => row.id === id)
    const metadata = { ...p.metadata, ...data.metadata }
    Object.assign(p, data, { metadata })
  }
  function addVariant(v: any) {
    prices.set(v.sku, v.prices[0].amount)
    return { ...v, id: 'variant_' + v.sku, price_set: { id: v.sku },
      inventory_items: [{ inventory_item_id: v.sku, required_quantity: 1 }] }
  }
  function workflow(name: keyof typeof flows, run: (input: any) => any) {
    t.mock.method(flows, name, () => ({ run: async ({ input }: any) => ({ result: run(input) }) }))
  }
  workflow('createProductsWorkflow', ({ products: [input] }) => {
    const item = { images: [], ...input, id: 'prod_' + input.handle, variants: input.variants.map(addVariant),
      options: input.options.map((o: any) => ({ ...o, id: o.title, values: o.values.map((value: string) => ({ value })) })) }
    products.push(item)
    return [item]
  })
  workflow('updateProductsWorkflow', ({ products: [input] }) => update(input.id, input))
  workflow('updateProductVariantsWorkflow', ({ product_variants }) => {
    for (const v of product_variants) Object.assign(products.flatMap(p => p.variants).find(row => row.id === v.id), v)
  })
  workflow('createProductVariantsWorkflow', ({ product_variants }) => {
    for (const v of product_variants) products.find(p => p.id === v.product_id).variants.push(addVariant(v))
  })
  for (const name of ['createInventoryLevelsWorkflow','updateInventoryLevelsWorkflow'] as const)
    workflow(name, ({ updates, inventory_levels }) => {
      for (const level of updates || inventory_levels) {
        assert.equal(level.location_id, 'loc')
        assert.equal(levels.has(level.inventory_item_id), Boolean(updates))
        levels.set(level.inventory_item_id, level)
      }
    })
  const locks = new Map<string, Promise<unknown>>()
  const services: any = {
    locking: { execute(key: string, job: () => Promise<unknown>) {
      const done = (locks.get(key) ?? Promise.resolve()).then(job, job)
      locks.set(key, done)
      return done
    } },
    query: { graph: ({ entity, filters }: any) => {
      assert.equal(entity, 'product')
      const data = structuredClone(products.filter(p => filters.handle?.includes(p.handle) || filters.id?.includes(p.id)))
      // The native graph expands the write-side option dictionary into value rows.
      for (const p of data) for (const v of p.variants)
        v.options = Object.entries(v.options).map(([option_id, value]) => ({ option_id, value }))
      return { data }
    } },
    logger: { info: (value: string) => logs.push(value) },
    product: {
      listProductCategories: () => ['rings','high-custom'].map(handle => ({ id: 'cat_' + handle, handle, name: handle, parent_category_id: 'parent' })),
      listProductTags: () => [{ id: 'gold', value: 'Gold' }],
      listProductCollections: () => [{ id: 'col', handle: 'aurora', title: 'Aurora' }],
      updateProducts: update,
    },
    customization: {
      upsertProductSpec: (spec: any) => specs.set(spec.product_id, spec),
      listProductSpecsByProductIds: () => specs,
    },
    fulfillment: { listShippingProfiles: () => [{ id: 'shipping' }] },
    inventory: { listInventoryLevels: () => Array.from(levels.values()) },
    pricing: {
      addPrices: (data: any[]) => data.forEach(p => prices.set(p.priceSetId, p.prices[0].amount)),
      listPriceLists: () => lists, createPriceLists: ([list]: any[]) => { lists.push({ ...list, id: 'pl' }); return lists },
      updatePriceLists: ([list]: any[]) => Object.assign(lists[0], list),
      addPriceListPrices: ([list]: any[]) => { lists[0].prices = list.prices },
      removePrices: () => { lists[0].prices = [] },
      calculatePrices: ({ id }: any) => id.map((key: string) => ({ id: key,
        calculated_amount: lists.find(l => l.status === 'active')?.prices.find((p: any) => p.price_set_id === key)?.amount ?? prices.get(key) })),
    },
  }
  // The write workflows in this fixture modify in-memory products. Keep the PG
  // readers on the same fixture data; the SQL itself runs in step5a1.
  setup(t, active, services)
  const scope = { resolve: (key: string) => services[key] }
  return { scope, products, lists, levels, prices, specs, logs, active,
    push: (data: unknown) => call('products/upsert', data, scope), live: (data: unknown) => call('products/publish', data, scope) }
}

test('taxonomy includes hierarchy, store warehouse and only the active named channel', async t => {
  const { scope, active } = catalog(t)
  const { data } = await call('taxonomy', {}, scope)
  assert.equal(data.categories[0].parent_category_id, 'parent')
  assert.equal(data.tags[0].value, 'Gold')
  assert.equal(data.collections[0].handle, 'aurora')
  assert.equal(data.default_location.id, 'loc')
  assert.deepEqual(data.sales_channel, active[0])
  active.length = 0
  assert.equal((await call('taxonomy', {}, scope)).code, 400)
})

test('standard upsert preserves SKU ids, sale list, draft/live status and default-location stock', async t => {
  const { push, live, products, lists, levels, prices, logs, scope } = catalog(t)
  assert.equal((await push({ ...ring, status: 'published' })).code, 400)
  assert.equal((await push({ ...ring, categories: ['missing'] })).code, 400)
  const first = (await push({...ring,image_width:300,image_height:600,cover_video_width:720,cover_video_height:1280,
    detail_video_width:1920,detail_video_height:1080})).data
  assert.equal(first.action, 'created')
  assert.equal(first.status, 'draft')
  assert.equal(first.price_usd, 249)
  assert.equal(first.variant_count, 2)
  assert.equal(first.image_count, 2)
  assert.ok(first.has_cover_video && first.has_detail_video)
  const p = products[0]
  assert.deepEqual([p.metadata.image_width,p.metadata.image_height,p.metadata.catalog_cover_video_width,p.metadata.catalog_cover_video_height,
    p.metadata.legacy.video_width,p.metadata.legacy.video_height],[300,600,720,1280,1920,1080])
  assert.equal(p.metadata.legacy.gallery_images[0].width,300)
  assert.equal(p.metadata.legacy.fresh_drops_weight, 12)
  assert.deepEqual(p.category_ids, ['cat_rings'])
  assert.deepEqual(p.tag_ids, ['gold'])
  assert.equal(p.collection_id, 'col')
  assert.equal(p.metadata.legacy.sale_price_list_id, 'pl')
  assert.equal(prices.get('AUR-YG-6'), 299)
  assert.equal(lists[0].prices[0].amount, 249)
  p.sales_channels.push({ id: 'unrelated' })
  const change = structuredClone(ring)
  change.variants[0].stocked_quantity = 4
  change.variants[0].sale_price_usd = 245
  const edited = (await push(change)).data
  assert.equal(edited.product_id, first.product_id)
  assert.equal(edited.action, 'updated')
  assert.equal(edited.status, 'draft')
  assert.deepEqual(p.sales_channels, [{ id: 'sc_1' }, { id: 'unrelated' }])
  assert.equal(products.length, 1)
  assert.equal(lists.length, 1)
  assert.equal(levels.get('AUR-YG-6').stocked_quantity, 4)
  assert.equal((await live({ handles: [p.handle], confirm:true })).code, 403)
  await grant(['products','products-publish'])
  t.after(() => grant(['products']))
  assert.equal((await live({ handles: [p.handle] })).code, 400)
  assert.equal(p.status, 'draft')
  const result = (await live({ handles: [p.handle], product_ids: [p.id], confirm: true })).data
  assert.equal(result.published.length, 1)
  assert.equal(result.published[0].storefront_url, 'https://www.365d4u.com/product/' + ring.handle)
  assert.equal((await push(change)).data.status, 'published')
  assert.equal(p.metadata.cli_audit.last_published_by, 'alice')
  assert.ok(p.metadata.cli_audit.last_pushed_at)
  await grant(['products'])
  assert.equal((await push({ ...change, status:'draft' })).code, 403)
  assert.equal(p.status, 'published')
  await grant(['products','products-publish'])
  assert.equal((await push({ ...change, status: 'draft' })).data.status, 'draft')
  const summary = (await call('products/status', { handles: p.handle + ',absent' }, scope)).data
  assert.deepEqual(summary.missing, ['absent'])
  for (const lookup of [p.id, p.handle]) {
    const detail = (await call('products/status', { lookup }, scope)).data.product
    assert.equal(detail.id, p.id)
    assert.equal(detail.price_usd, 245)
    assert.deepEqual([detail.image_width,detail.cover_video_width,detail.detail_video_width,detail.video_width],[300,720,1920,1920])
    assert.equal(detail.variants.length, p.variants.length)
    assert.ok(detail.variants.some((v: any) => v.price_usd === 245))
    assert.ok(!JSON.stringify(detail).includes('cli_audit'))
  }
  assert.equal((await call('products/status', { lookup: 'absent' }, scope)).code, 404)
  assert.equal(summary.products[0].price_usd, 245)
  assert.equal(summary.products[0].status, 'draft')
  assert.equal(p.metadata.cli_audit.actor_id, 'alice')
  assert.equal(p.metadata.cli_audit.actor_name, 'Alice')
  assert.equal(JSON.parse(logs[0]).actor_id, 'alice')
  assert.equal(JSON.parse(logs[0]).actor_name, 'Alice')
  assert.ok(!logs.join('').includes(one))
})

test('concurrent retries create once, preserve consumed quota and disable exhausted sales', async t => {
  const { push, products, lists } = catalog(t)
  const results = await Promise.all([push(ring), push(ring)])
  assert.deepEqual(results.map(r => r.data.action), ['created', 'updated'])
  assert.equal(products.length, 1)
  assert.equal(lists.length, 1)
  const p = products[0]
  Object.assign(p.metadata.legacy.seckill, { total: 3, sold: 5 })
  await push(ring)
  assert.equal(p.metadata.legacy.seckill.total, 3)
  Object.assign(p.metadata.legacy.seckill, { total: 0, sold: 8, enabled: false })
  assert.equal((await push(ring)).data.price_usd, 299)
  assert.equal(lists[0].status, 'draft')
  assert.equal(p.metadata.legacy.seckill.total, 0)
})

test('quote upserts a normalized specification with no fake price or retail variant', async t => {
  await grant(['products','products-publish'])
  t.after(() => grant(['products']))
  const { push, live, products, specs, prices } = catalog(t)
  const created = (await push(pendant)).data
  const result = (await push({ ...pendant, deposit_cents: 15000 })).data
  assert.equal(created.product_id, result.product_id)
  assert.equal(result.mode, 'custom_quote')
  assert.equal(result.status, 'draft')
  assert.equal(result.deposit_cents, 15000)
  assert.equal(result.price_usd, null)
  assert.equal(products.length, 1)
  assert.equal(specs.size, 1)
  assert.equal(prices.size, 0)
  assert.equal(specs.get(result.product_id).self_serve_deposit_enabled, true)
  assert.equal(specs.get(result.product_id).estimated_total_max_cents, 120000)
  const item = (await live({ product_ids: [result.product_id], confirm: true })).data.published[0]
  assert.equal(item.status, 'published')
})

test('publish returns per-item failures for missing title/media/price/spec or unknown handle', async t => {
  await grant(['products','products-publish'])
  t.after(() => grant(['products']))
  const { push, live, products, specs, prices } = catalog(t)
  await push(ring)
  await push(pendant)
  const [p,q] = products
  const request = { handles: [p.handle, q.handle, 'absent'], confirm: true }
  p.title = ' '
  specs.clear()
  const failed = (await live(request)).data.failed
  assert.equal(failed.length, 3)
  assert.match(JSON.stringify(failed), /specification/)
  assert.match(JSON.stringify(failed), /title/)
  p.title = 'Ring'
  p.images = []
  p.thumbnail = null
  assert.match(JSON.stringify((await live(request)).data.failed), /image/)
  p.thumbnail = ring.images[0]
  prices.clear()
  p.variants = []
  assert.match(JSON.stringify((await live(request)).data.failed), /USD/)
  assert.ok(products.every(product => product.status === 'draft'))
})

async function grant(permissions: string[], admin = false) {
  await pg.query("UPDATE d4u_staff_direct_grant SET permissions=$1,is_super_admin=$2 WHERE open_id='alice'", [permissions, admin])
}

test('live per-method CLI domains include active staff with no grants and deny unknown paths', async t => {
  setup(t)
  t.after(() => grant(['products']))
  for (const [permission, expected] of [
    ['super_admin', ['catalog','reviews','daily']], ['products', ['catalog','daily']],
    ['content-read', ['content_read']], ['reviews', ['reviews']], ['store-settings', []], ['', []],
  ] as [string, string[]][]) {
    await grant(permission && permission !== 'super_admin' ? [permission] : [], permission === 'super_admin')
    const me = await call('whoami')
    assert.equal(me.code, 200)
    assert.deepEqual(me.data.cli_domains, expected)
    assert.equal(me.headers['x-d4u-cli-latest-version'], D4U_CLI_LATEST_VERSION)
    for (const [domain, path] of [['catalog','products/publish'], ['daily','daily/publish'], ['reviews','reviews/moderate']] as const) {
      assert.equal((await call(path)).code, expected.includes(domain) && (domain !== 'catalog' || permission==='super_admin') ? 400 : 403)
      assert.equal((await call(path, {}, {}, '')).code, 401)
      assert.equal((await call(path, {}, {}, one, '0.2.0')).code, 426)
    }
  }
  for (const path of ['reviews/upsert', 'daily/publish', 'daily/list/extra', 'whoami/', 'products/publish']) {
    const res = response()
    catalogAccess({ method: 'GET', originalUrl: '/admin/catalog-cli/' + path } as any, res as any, () => assert.fail())
    assert.equal(res.code, 403)
  }
})

for (const kind of ['image','video']) test(kind + ' tickets stay bound to actor and CLI purpose across all domains', async t => {
  setup(t)
  await grant(['products','reviews'])
  t.after(() => grant(['products']))
  const video = kind === 'video'
  const data = { kind, filename: video ? 'show.mp4' : 'photo.png', content_type: video ? 'video/mp4' : 'image/png', content_length: 64 }
  let valid = false
  t.mock.method(S3Client.prototype, 'send', async (cmd: any) => {
    const file = { ContentLength: 64, ContentType: data.content_type, ETag: '"etag"' }
    if (cmd instanceof HeadObjectCommand) {
      if (!cmd.input.Key?.includes('pending-')) throw { $metadata: { httpStatusCode: 404 } }
      return file
    }
    if (cmd instanceof GetObjectCommand) {
      const bytes = Buffer.alloc(video ? 12 : 32)
      if (valid) (video ? Buffer.from('....ftypisom') : Buffer.from([137,80,78,71,13,10,26,10])).copy(bytes)
      return { ...file, ContentLength: bytes.length, ContentRange: 'bytes 0-' + (bytes.length - 1) + '/64',
        Body: { transformToByteArray: async () => bytes } }
    }
    if (cmd instanceof CopyObjectCommand) assert.match(cmd.input.CacheControl!, /31536000, immutable/)
    return {}
  })
  const prefixes = ['', 'reviews/', 'daily/'] as const
  for (const domain of prefixes) {
    const max = (video && domain !== 'reviews/' ? 50 : 10) * 1024 ** 2
    assert.equal((await call(`${domain}media/prepare`, { ...data, content_length: max + 1 })).code, 400)
    const signed = (await call(`${domain}media/prepare`, data)).data
    assert.equal(new URL(signed.upload_url).searchParams.get('X-Amz-Expires'), '300')
    const ticket = { kind, upload_ticket: signed.upload_ticket }
    for (const other of prefixes) if (domain !== other)
      assert.equal((await call(`${other}media/complete`, ticket)).code, video ? 400 : 403)
    valid = false
    assert.equal((await call(`${domain}media/complete`, ticket)).code, 400)
    valid = true
    const done = await call(`${domain}media/complete`, ticket)
    assert.equal(done.code, 200)
    if (domain) assert.ok(done.data.url.includes('/medusa/' + (domain === 'reviews/' ? 'review-' : video ? 'daily-video-' : 'daily-')))
  }
})

async function storefront(action: string, context?: string) {
  const res = response()
  await legacy({ query: { action, context }, scope: { resolve: () => ({
    listContentRecords: async ({ key }: { key: string }) => [{ payload: await contentRecord(key) }],
  }) } } as any, res as any)
  return res.data
}
const mediaUrl = 'https://img.3654u.top/test_c365/medusa/fixture.mp4'

test('store reviews stay pending until confirmed, preserve identity, dates, media and counts across edits', async t => {
  setup(t)
  await grant(['reviews'])
  t.after(() => grant(['products']))
  const input = { source_id: 'customer-1', source_platform: ' Instagram ', reviewer_name: 'Test', reviewer_email: 'test@example.com',
    rating: 4, review_date: '2026-01-02', content: 'Example review', store_reply: 'Thank you', media: [mediaUrl], helpful_count: 3 }
  const push = (body: unknown) => call('reviews/upsert', body)
  assert.equal((await push({ ...input, status: 'approved' })).code, 400)
  assert.equal((await push({ ...input, source_platform: 'unknown' })).code, 400)
  const first = (await push(input)).data
  assert.equal(first.source_platform, 'instagram')
  assert.equal(first.status, 'pending')
  assert.equal((await push({ ...input, id: 'another-id' })).code, 400)
  assert.equal((await push({ ...input, source_id: first.id })).code, 400)
  const ids = [input.source_id]
  const key = 'review-private:reviews:' + first.id
  assert.deepEqual(await contentRecord(key), { review_id: first.id, email: input.reviewer_email })
  assert.equal((await storefront('reviews')).total, 0)
  const list = (await call('reviews/list', { status: 'pending', q: 'Example' })).data
  assert.equal((await call('products/list')).code, 403)
  assert.equal((await call('reviews/list', { rating: '4' })).data.count, 1)
  assert.equal((await call('reviews/list', { rating: '5' })).data.count, 0)
  assert.equal((await call('reviews/list', { rating: '6' })).code, 400)
  const detail = (await call('reviews/status', { ids: first.id, detail: '1' })).data.reviews[0]
  assert.equal(detail.content, input.content)
  assert.equal(detail.store_reply, 'Thank you')
  const policy = {revision:0,require_approval:true,blocked_words:['spam']}
  assert.equal((await call('reviews/policy',policy)).data.revision,1)
  assert.equal((await call('reviews/policy',policy)).code,400)
  assert.equal(detail.media[0].url, mediaUrl)
  assert.equal(detail.pinned, null)
  assert.ok(!JSON.stringify(detail).includes(input.reviewer_email))
  assert.equal(list.reviews[0].has_video, true)
  assert.equal(list.reviews[0].source_platform, 'instagram')
  const status = (await call('reviews/status', { ids: first.id + ',missing' })).data
  assert.deepEqual(status.missing, ['missing'])
  assert.deepEqual(list.reviews, status.reviews)
  assert.ok(!JSON.stringify([first, status, list, await contentRecord('reviews')]).includes(input.reviewer_email))
  const moderate = (status: string, confirm?: boolean) => call('reviews/moderate', { ids, status, confirm })
  for (const confirm of [undefined, false]) assert.equal((await moderate('approved', confirm)).code, 400)
  for (const status of ['approved','spam','trash','pending','approved']) {
    const result = await moderate(status, true)
    assert.equal(result.data.updated[0].status, status)
    assert.equal(result.data.updated[0].source_platform, 'instagram')
    const page = await storefront('reviews')
    assert.equal(page.total, Number(status === 'approved'))
    if (page.total) {
      assert.equal(page.reviews[0].review_date, '2026-01-02T00:00:00.000Z')
      assert.equal(page.reviews[0].helpful_count, 3)
      assert.equal(page.reviews[0].media[0].url, mediaUrl)
      assert.equal(page.reviews[0].source_id, undefined)
      const home = await storefront('reviews', 'home')
      assert.equal(home.reviews[0].source_platform, 'instagram')
      assert.equal(page.reviews[0].source_platform, 'instagram')
      assert.ok(!JSON.stringify([page, home]).includes(input.reviewer_email))
    }
  }
  const identity = { customer_id: 'cust', email: 'old@example.org', submission_mode: 'guest' }
  await pg.query('UPDATE d4u_content_record SET payload=$1 WHERE key=$2', [JSON.stringify(identity), key])
  const next = (await push({ ...input, source_platform: undefined, content: 'Revised review' })).data
  assert.equal(next.id, first.id)
  assert.equal(next.source_platform, 'instagram')
  assert.equal(next.status, 'pending')
  assert.equal((await storefront('reviews')).total, 0)
  assert.deepEqual(await contentRecord(key), identity)
  assert.equal((await contentRecord('reviews')).total, 1)
  assert.equal(next.revision, 7)
  const audit = await pg.query("SELECT payload FROM d4u_content_record WHERE key LIKE 'admin-event:%' AND payload->>'subject'='reviews'")
  assert.equal(audit.rows.length, 7)
  assert.ok(!JSON.stringify(audit.rows).includes('@'))
})

test('daily isolates drafts, projects only confirmed fields, resolves duplicate anchors and rolls back oversized payloads', async t => {
  setup(t)
  await grant(['store-settings'])
  for (const path of ['daily/media/prepare','daily/media/complete','daily/upsert','daily/publish','daily/unpublish'] as const)
    assert.equal((await call(path)).code,403,path)
  await grant(['products'])
  t.after(() => grant(['products']))
  const key = 'feishu_daily_shipments', drafts = 'daily_shipments_drafts'
  const history = { record_id: 'recABC', fields: { '产品编号': 'Order #OLD', '邮箱': 'legacy@example.org', '时间': 1700000000000 } }
  const original = { data: { data: { items: [history], cursor: 1 } }, code: 0 }
  await pg.query("INSERT INTO d4u_content_record(id,key,payload) VALUES('live',$1,$2)", [key, JSON.stringify(original)])
  const input = { source_id: 'job-1', product_code: 'Order #A / B+7', completed_at: '2026-12-21T10:00:00+08:00', media: [mediaUrl] }
  const upsert = (body: unknown) => call('daily/upsert', body)
  for (const fields of [{ email: 'x@example.com' }, { product_code: 'a@example.com' }, { media: [] },
    { media: [mediaUrl.replace('test_', '')] }, { media: ['https://bad.example.com/a.png'] }])
    assert.equal((await upsert({ ...input, ...fields })).code, 400)
  assert.equal((await upsert(input)).data.status, 'draft')
  await upsert({ ...input, source_id: 'job-2' })
  assert.equal((await contentRecord(drafts)).items.length, 2)
  assert.deepEqual(await storefront(key), original)
  const ids = ['job-1','job-2']
  for (const path of ['daily/publish','daily/unpublish'] as const)
    for (const confirm of [undefined,false]) assert.equal((await call(path, { ids, confirm })).code, 400)
  const published = (await call('daily/publish', { ids, confirm: true })).data.published
  assert.deepEqual(published.map((r: any) => r.anchor_id), ['A-B-7','A-B-7-2'])
  assert.equal(published[1].public_url, 'https://www.365d4u.com/timeline#A-B-7-2')
  const live = await storefront(key)
  assert.deepEqual(live.data.data.items[0], { record_id: 'cli:job-1', fields: {
    '产品编号': input.product_code, '时间': Date.parse(input.completed_at), '每日出货素材': [{ media_url: mediaUrl, type: 'video' }],
  } })
  assert.deepEqual(live.data.data.items[2], history)
  assert.equal((await upsert({ ...input, product_code: 'site-header' })).data.status, 'draft_changes')
  assert.deepEqual(await storefront(key), live)
  const status = (await call('daily/status', { ids: 'cli:job-1,recABC,absent' })).data
  const details = (await call('daily/status', { ids: 'job-1,recABC,job-2', detail: '1' })).data.items
  assert.equal(details[0].title, 'site-header')
  assert.deepEqual(details[0].media, [{ type: 'video', url: mediaUrl }])
  assert.deepEqual(details[2].media, details[0].media)
  assert.ok(!JSON.stringify(details).includes('legacy@example.org'))
  assert.equal(status.items[0].anchor_id, 'A-B-7')
  assert.equal(status.items[1].status, 'published')
  assert.deepEqual(status.missing, ['absent'])
  assert.equal((await call('daily/list', { status: 'draft' })).data.count, 1)
  assert.equal((await call('daily/status', { ids: Array(31).fill('a').join(',') })).code, 400)
  const change = { ids: ['job-1'], confirm: true }
  assert.equal((await call('daily/publish', change)).data.published[0].anchor_id, 'shipment-site-header')
  assert.equal((await storefront(key)).data.data.items.length, 3)
  assert.equal((await call('daily/unpublish', { ids, confirm: true })).data.unpublished[0].status, 'draft')
  assert.deepEqual(await storefront(key), original)
  assert.equal((await call('daily/unpublish', { ids: ['recABC'], confirm: true })).data.failed.length, 1)
  const large = { ...original, extra: '大'.repeat(682000) }
  await pg.query('UPDATE d4u_content_record SET payload=$1 WHERE key=$2', [JSON.stringify(large), key])
  assert.equal((await call('daily/publish', change)).code, 400)
  assert.equal((await contentRecord(key)).data.data.items.length, 1)
  assert.ok((await contentRecord(drafts)).items.every((r: any) => r.status === 'draft'))
  assert.equal((await pg.query("SELECT key FROM d4u_content_record WHERE key LIKE 'admin-event:%' AND payload->>'subject'=$1", [drafts])).rows.length, 6)
})

test('landing and public catalog enforce exact methods, live grants and no write escalation',async t=>{
  setup(t)
  t.after(()=>grant(['products']))
  const rules = {
    'GET tracking/feeds/status':['tracking','tracking-manage'],
    'GET tracking/feeds/audit':['tracking','tracking-manage'],
    'GET tracking/feeds/sample':['tracking','tracking-manage'],
    'POST tracking/feeds/refresh':['tracking-manage'],
    'GET tracking/schema':['tracking','tracking-manage'],
    'GET tracking/audit':['tracking','tracking-manage'],
    'GET tracking/rules':['tracking','tracking-manage'],
    'PUT tracking/rules':['tracking-manage'],
    'POST tracking/rules/validate':['tracking','tracking-manage'],
    'POST tracking/rules/preview':['tracking','tracking-manage'],
    'POST tracking/rules/publish':['tracking-manage'],
    'POST tracking/rules/rollback':['tracking-manage'],
    'GET tracking/channels':['tracking','tracking-manage'],
    'PUT tracking/channels/meta':['tracking-manage'],
    'PUT tracking/channels/meta/secret':['tracking-manage'],
    'POST tracking/channels/ga4/test-event':['tracking-manage'],
    'GET tracking/events':['tracking','tracking-manage'],
    'POST tracking/events/std_pay_1/replay':['tracking-manage'],
    'GET tracking/attributions':['tracking','tracking-manage'],
    'GET storefront/config':['store-settings','landing-edit'],
    'GET catalog/list':['products','catalog-read'],
    'GET catalog/products/ring':['products','catalog-read'],
    'GET landing/schema':['store-settings','landing-edit','landing-preview'],
    'GET landing/ld_1':['landing-edit','landing-preview'],
    'GET landing/ld_1/status':['landing-edit','landing-preview'],
    'POST landing/validate':['landing-edit'],
    'POST landing/preview':['landing-edit'],
    'POST landing/ld_1/refresh':['landing-edit'],
    'POST landing/ld_1/revoke':['landing-edit'],
    'POST products/publish':['products','products-publish'],
    'GET products/list':['products','content-read'],
    'GET products/status':['products','content-read'],
  }
  for (const p of ['store-settings','products','products-publish','products+products-publish','catalog-read','landing-edit','landing-preview','super_admin','tracking','tracking-manage',
    'content-read','content-read+catalog-read','content-read+landing-preview','content-read+landing-edit']) {
    const grants = p==='super_admin' ? [] : p.split('+')
    await grant(grants,p==='super_admin')
    const req:any = { get: (k:string)=>k==='Authorization'?'Bearer '+one:'0.13.0' }
    await requireCliStaffAuth(req,response() as any,()=>{})
    if (p==='products') assert(cliActor(req)?.permissions.includes('catalog-read'))
    for (const [key,permissions] of Object.entries(rules)) {
      const [method,path] = key.split(' ')
      Object.assign(req,{method,originalUrl:'/admin/catalog-cli/'+path+'?offset=0'})
      const res = response()
      let allowed = false
      catalogAccess(req,res as any,()=>{ allowed=true })
      assert.equal(allowed,p==='super_admin' || (key==='POST products/publish' ? permissions.every(code=>grants.includes(code)) : grants.some(code=>permissions.includes(code))),p+' '+key)
      if (!allowed) assert.equal(res.code,403)
    }
    for (const [method,path] of [['GET','landing/preview'],['HEAD','landing/schema'],['POST','catalog/list'],
      ['GET','landing/ld_1/revoke'],['POST','landing/ld_1/refresh/'],['GET','catalog/products/a/b']]) {
      Object.assign(req,{method,originalUrl:'/admin/catalog-cli/'+path})
      const res = response()
      catalogAccess(req,res as any,()=>assert.fail('unexpected route'))
      assert.equal(res.code,403)
    }
  }
})

async function productTables(t: TestContext) {
  await pg.exec(`
    CREATE TABLE product(id text, handle text, title text, status text, thumbnail text, metadata jsonb, created_at timestamp DEFAULT now(), deleted_at timestamp);
    CREATE TABLE product_category(id text, handle text, deleted_at timestamp);
    CREATE TABLE product_category_product(product_id text, product_category_id text);
  `)
  t.after(async () => { await pg.exec('DROP TABLE product_category_product, product_category, product') })
}

test('content-read role allows only the eight CLI reads with d4u 0.13.0', async t => {
  const { scope } = catalog(t)
  await productTables(t)
  await grant([])
  t.after(async () => {
    await pg.exec(`
      DELETE FROM d4u_staff_role_subject WHERE role_id='reader';
      DELETE FROM d4u_staff_role_permission WHERE role_id='reader';
      DELETE FROM d4u_staff_role WHERE id='reader';
    `)
    await grant(['products'])
  })
  await pg.exec(`
    INSERT INTO d4u_staff_role VALUES ('feishu','app','reader','内容','');
    INSERT INTO d4u_staff_role_subject VALUES ('feishu','app','reader','person','alice');
    INSERT INTO d4u_staff_role_permission VALUES ('feishu','app','reader','content-read');
  `)
  const reads = new Map<keyof typeof routes, object>([
    ['whoami', {}], ['taxonomy', {}], ['products/list', {}], ['products/status', { handles: 'absent' }],
    ['daily/list', {}], ['daily/status', { ids: 'absent' }],
    ['reviews/list', {}], ['reviews/status', { ids: 'absent' }],
  ])
  for (const path of Object.keys(routes) as (keyof typeof routes)[]) {
    const res = await call(path, reads.get(path), scope, one, '0.13.0')
    assert.equal(res.code, reads.has(path) ? 200 : 403, path)
    if (path === 'whoami') {
      assert.deepEqual(res.data.permissions, ['content-read'])
      assert.deepEqual(res.data.cli_domains, ['content_read'])
    }
  }
})

test('product list filters before pagination, orders ties, and keeps the total on empty pages', async t => {
  setup(t)
  await productTables(t)
  await pg.exec(`
    INSERT INTO product(id,handle,title,status) VALUES
      ('b','rose','Rose ring','draft'), ('a','blue','Blue ring','draft'), ('c','other','Other','published');
    INSERT INTO product_category VALUES ('cat1','rings',null);
    INSERT INTO product_category_product VALUES ('a','cat1'),('b','cat1');
  `)
  for (const category of ['cat1', 'rings']) {
    const filters = { category, q: 'RING', status: 'draft', limit: '1' }
    const page = (await call('products/list', filters)).data
    assert.equal(page.count, 2)
    assert.equal(page.products[0].id, 'a')
    assert.deepEqual((await call('products/list', { ...filters, offset: '2' })).data,
      { products: [], count: 2, limit: 1, offset: 2 })
  }
  assert.equal((await call('products/list', { limit: '101' })).code, 400)
  assert.equal((await call('products/list', { status: 'unknown' })).code, 400)
})

test('catalog upsert clears dimensions on replacement or removal, and preserves the unchanged slots',async t=>{
  const {push,products} = catalog(t)
  const sized = {...ring,image_width:400,image_height:800,cover_video_width:640,cover_video_height:360,
    video_width:480,video_height:720}
  assert.equal((await push(sized)).code,200)
  const result = (await push({...ring,catalog_cover_video:'https://img.365d4u.com/another.mp4'})).data
  assert.deepEqual([result.cover_video_width,result.video_width,result.image_width],[null,480,400])
  const cleared = await push({...ring,video:null,catalog_cover_video:null,images:[],thumbnail:null})
  assert.equal(cleared.code,200)
  const m = products[0].metadata
  assert.deepEqual([m.image_width,m.image_height,m.catalog_cover_video_width,m.catalog_cover_video_height,
    m.legacy.video_width,m.legacy.video_height],Array(6).fill(null))
  assert.deepEqual(m.legacy.gallery_images,[])
})

test('Stories IAM separates review, edits and publication including atomic prepend',async t=>{
  setup(t)
  t.after(()=>grant(['products']))
  for (const role of ['stories-read','stories-edit','stories-publish','super_admin','products']) {
    await grant(role==='super_admin' ? [] : [role],role==='super_admin')
    const read = role !== 'products', edit = role === 'stories-edit', publish = role === 'stories-publish'
    for (const [method,path,expected,body] of [
      ['GET','',read],['GET','/homepage',read],['GET','/high-custom/diff',read],
      ['GET','/homepage/history',read],['POST','/homepage/validate',read],
      ['PUT','/homepage/draft',edit],['DELETE','/homepage/draft',edit],
      ['POST','/media/prepare',edit],['POST','/media/complete',edit],
      ['POST','/homepage/prepend',edit,{}],['POST','/homepage/prepend',publish,{publish:true}],
      ['POST','/homepage/publish',publish],['POST','/homepage/rollback',publish],
    ] as const) {
      const req:any = {method,body,originalUrl:'/admin/catalog-cli/stories'+path,
        get:(name:string)=>name==='Authorization'?'Bearer '+one:'0.13.0'}
      const res = response()
      let allowed = false
      await requireCliStaffAuth(req,res as any,()=>catalogAccess(req,res as any,()=>{ allowed=true }))
      assert.equal(allowed,expected || role === 'super_admin',role+' '+method+' '+path)
      if (!allowed) assert.equal(res.code,403)
      if (read) assert.ok(cliActor(req)?.permissions.includes('stories-read'))
    }
  }
})

test('For You CLI grants are separate from category permissions, including revoke and atomic prepend',async t=>{
  setup(t)
  t.after(()=>grant(['products']))
  for (const role of ['content-read','category-edit','category-publish','super_admin','products','for-you-select','for-you-manage']) {
    await grant(role==='super_admin' ? [] : [role],role==='super_admin')
    const manage = role==='for-you-manage' || role==='super_admin'
    const select = manage || role==='for-you-select'
    for (const [method,path,permission,body] of [
      ['GET','','select'],['GET','/ring','select'],['GET','/all/diff','select'],
      ['GET','/ring/history','manage'],['POST','/ring/validate','select'],
      ['PUT','/ring/draft','select'],['DELETE','/ring/draft','manage'],
      ['POST','/ring/reset','manage'],
      ['POST','/ring/prepend','select',{}],['POST','/ring/prepend','select',{publish:true}],
      ['POST','/ring/publish','select'],['POST','/ring/rollback','manage'],
    ] as const) {
      const req:any = {method,body,originalUrl:'/admin/catalog-cli/high-custom-pins'+path,
        get:(name:string)=>name==='Authorization'?'Bearer '+one:'0.13.0'}
      const res = response()
      let allowed = false
      await requireCliStaffAuth(req,res as any,()=>catalogAccess(req,res as any,()=>{ allowed=true }))
      assert.equal(allowed,permission==='select' ? select : manage,role+' '+method+' '+path)
      if (!allowed) {
        assert.equal(res.code,403)
        assert.deepEqual(res.data,{code:'PERMISSION_DENIED',required_permission:'for-you-'+permission,
          message:'Missing required permission: for-you-'+permission})
      }
    }
    for (const [method,action,expected] of [
      ['GET','page',['content-read','category-edit','category-publish','products'].includes(role)],
      ['POST','draft',role==='category-edit'],['POST','publish',role==='category-publish'],
    ] as const) {
      const req:any = {method,originalUrl:'/admin/catalog-cli/categories/ring/'+action,
        get:(name:string)=>name==='Authorization'?'Bearer '+one:'0.13.0'}
      const res = response()
      let allowed = false
      await requireCliStaffAuth(req,res as any,()=>catalogAccess(req,res as any,()=>{allowed=true}))
      assert.equal(allowed,expected || role==='super_admin',role+' category '+action)
    }
  }
})

test('pin API validates, returns current locks, audits and signs only committed publications',async t=>{
  setup(t)
  for (const Migration of [Migration20261226077300,Migration20261223054600]) {
    const migration = new Migration(null!,null!)
    await migration.up()
    for (const sql of migration.getQueries()) await pg.query(String(sql))
  }
  await grant(['for-you-select'])
  t.after(()=>grant(['products']))
  const service = new HighCustomPinsService()
  const secret = 'local-hmac'
  process.env.STOREFRONT_REVALIDATE_URL = 'https://mock.invalid/refresh'
  process.env.STOREFRONT_REVALIDATE_INTERNAL_SECRET = secret
  const calls:RequestInit[] = []
  let offline = false
  t.mock.method(globalThis,'fetch',async (_,init:RequestInit)=>{
    calls.push(init)
    return new Response('',{status:offline ? 503 : 200})
  })
  const send = async (action:Parameters<typeof pinsRoute>[0],body:object={},version='0.13.0')=>{
    const method = action === 'draft' ? 'PUT' : action === 'revoke' ? 'DELETE'
      : ['list','get','diff','history'].includes(action) ? 'GET' : 'POST'
    const suffix = action === 'list' ? '' : '/ring'+(action === 'get' ? '' : '/'+(action === 'revoke' ? 'draft' : action))
    const req:any = {method,body,originalUrl:'/admin/catalog-cli/high-custom-pins'+suffix,params:{scope:'ring'},
      scope:{resolve:()=>service},get:(name:string)=>name==='Authorization'?'Bearer '+one:
        name.toLowerCase() === 'x-d4u-cli-command' ? 'pins '+action : version}
    const res = response()
    let allowed = false
    await requireCliStaffAuth(req,res as any,()=>catalogAccess(req,res as any,()=>{allowed=true}))
    if (allowed) await pinsRoute(action)(req,res as any)
    return res
  }
  const items = [{kind:'daily_story',title:'Studio',cover_image_url:'https://img.3654u.top/CD26ABC987.jpg'}]
  assert.equal((await send('get',{},'0.10.0')).code,426)
  assert.equal((await send('list')).data.scopes.length,10)
  assert.equal((await send('get')).data.version,null)
  assert.equal((await send('validate',{items})).data.valid,true)
  assert.equal((await send('validate',{items:[{...items[0],title:'中文'}]})).code,400)
  assert.equal((await send('prepend',{items,publish:'true'})).code,400)
  assert.equal((await send('draft',{items})).data.revision,1)
  assert.equal((await send('diff')).data.added.length,1)
  const conflict = await send('publish',{expected_revision:0})
  assert.equal(conflict.code,409)
  assert.deepEqual([conflict.data.current_revision,conflict.data.current_live_version],[1,null])
  assert.equal(calls.length,0)
  assert.equal((await send('publish')).data.revalidation,'succeeded')
  assert.equal((await send('revoke')).data.required_permission,'for-you-manage')
  await grant(['for-you-manage'])
  assert.equal((await send('reset')).data.version,2)
  assert.equal((await send('rollback',{version:1})).data.version,3)
  const prepend = {items,publish:true,idempotency_key:'private-retry-key'}
  assert.equal((await send('prepend',prepend)).data.version,4)
  assert.equal((await send('prepend',prepend)).data.replayed,true)
  assert.equal(calls.length,4)
  for (const call of calls) {
    const headers = new Headers(call.headers)
    const body = JSON.stringify({tags:['high-custom-pins'],paths:['/product-category/high-custom']})
    assert.equal(call.body,body)
    const timestamp = headers.get('x-d4u-revalidate-timestamp')
    assert.equal(headers.get('x-d4u-revalidate-signature'),createHmac('sha256',secret).update(timestamp+'.'+body).digest('hex'))
  }
  offline = true
  assert.equal((await send('reset')).data.revalidation,'degraded')
  assert.equal((await send('history')).data.versions.length,5)
  const {rows} = await pg.query<any>("SELECT * FROM d4u_staff_audit_log WHERE resource_type='high_custom_pins' ORDER BY occurred_at")
  assert.equal(rows.length,6)
  assert.ok(rows.every(r=>r.actor_id === 'alice' && r.resource_id === 'ring' && r.source_channel === 'cli'))
  const details = rows.find(r=>r.cli_command === 'pins publish').safe_summary_json
  assert.deepEqual([details.previous_version,details.version,details.previous_revision,details.revision,details.count],[null,1,1,2,1])
  assert.equal(details.action_kind,'publish')
  assert.equal(details.changes.added[0].title,'Studio')
  assert.deepEqual(Object.keys(details.changes.added[0]).sort(),['kind','pin_id','title','to_position'])
  assert.doesNotMatch(JSON.stringify(rows),/private-retry-key|CD26ABC987|https:|local-hmac/)
  const refreshes = calls.length
  for (const role of ['for-you-select','for-you-manage','super_admin']) {
    await grant(role==='super_admin' ? [] : [role],role==='super_admin')
    assert.equal((await send('draft',{items:[]})).code,200)
    const before = (await send('get')).data
    const rejected = await send('publish')
    assert.equal(rejected.code,422)
    assert.equal(rejected.data.code,'EMPTY_PUBLISH_USE_RESET')
    if (role!=='for-you-select') {
      const rollback = await send('rollback',{version:2})
      assert.equal(rollback.code,422)
      assert.equal(rollback.data.code,'EMPTY_PUBLISH_USE_RESET')
    }
    assert.deepEqual((await send('get')).data,before)
    assert.equal(calls.length,refreshes)
  }
  assert.equal((await send('history')).data.versions.length,5)
  assert.equal((await send('revoke')).code,200)
  offline=false
  assert.equal((await send('reset')).data.revalidation,'succeeded')
  assert.equal(calls.length,refreshes+1)
})

test('banner CLI restricts settings access, audits the IAM principal and conflicts on stale revision', async t => {
  setup(t)
  t.after(() => grant(['products']))
  await pg.exec("CREATE OR REPLACE FUNCTION d4u_invoice_actor_name(text) RETURNS text LANGUAGE sql AS 'SELECT $1'")
  const rows: any[] = []
  t.mock.method(auditQueue, 'add', row => rows.push(row))
  async function send(body?: object) {
    const req: any = {
      originalUrl:'/admin/catalog-cli/banners', method: body ? 'POST' : 'GET', body,
      get:(name:string) => name === 'Authorization' ? 'Bearer '+one :
        name.toLowerCase() === 'x-d4u-cli-command' ? body ? 'banner add' : 'banner list' : D4U_CLI_LATEST_VERSION,
    }
    const res = Object.assign(new EventEmitter(), response(), {statusCode:200})
    let allowed = false
    staffAudit(req,res as any,()=>{})
    await requireCliStaffAuth(req,res as any,()=>catalogAccess(req,res as any,()=>{allowed=true}))
    if (allowed) await (body ? saveBanners : getBanners)(req,res as any)
    res.statusCode = res.code
    res.emit('finish')
    return res
  }
  await grant(['products'])
  assert.equal((await send()).code,403)
  await grant(['store-settings'])
  const initial = await send()
  assert.equal(initial.code,200)
  const body = {revision:initial.data.revision, slides:[{image_url:'/a.webp',enabled:false}]}
  assert.equal((await send(body)).code,403)
  await grant(['store-settings-edit'])
  const saved = await send(body)
  assert.equal(saved.code,200)
  assert.equal(saved.data.slides[0].enabled,false)
  assert.equal(saved.data.revision,(await send()).data.revision)
  assert.equal((await send(body)).code,409)
  const event = rows.find(r=>r.cli_command==='banner add' && r.status_code===200)
  assert.equal(event.actor_id,'alice')
  assert.equal(event.source_channel,'cli')
  assert.equal(event.resource_type,'banners')
  assert.doesNotMatch(JSON.stringify(event),/a\.webp/)
})

async function bannerMedia(action: 'prepare' | 'complete', body: object, token = one) {
  const req: any = {
    method: 'POST', originalUrl: '/admin/catalog-cli/banners/media/' + action, body,
    get: (name: string) => name === 'Authorization' ? token && 'Bearer ' + token :
      name.toLowerCase() === 'x-d4u-cli-command' ? 'banner upload' : D4U_CLI_LATEST_VERSION,
  }
  const res = Object.assign(new EventEmitter(), response(), { statusCode: 200 })
  let allowed = false
  staffAudit(req, res as any, () => {})
  await requireCliStaffAuth(req, res as any, () => catalogAccess(req, res as any, () => { allowed = true }))
  if (allowed) await (action === 'prepare' ? prepareBanner : completeBanner)(req, res as any)
  res.statusCode = res.code
  res.emit('finish')
  return res
}

const artwork = { kind: 'image', slot: 'pc', content_type: 'image/webp', filename: 'banner-pc.webp', content_length: 64 }
const clip = { kind: 'video', slot: 'video', content_type: 'video/mp4', filename: 'banner.mp4', content_length: 64 }

test('banner media requires settings edit, accepts metadata only and fails closed without configured R2', async t => {
  setup(t)
  t.after(() => grant(['products']))
  const events: any[] = []
  t.mock.method(auditQueue, 'add', row => events.push(row))
  await grant(['store-settings', 'products', 'category-edit'])
  for (const action of ['prepare', 'complete'] as const) {
    assert.equal((await bannerMedia(action, artwork, '')).code, 401)
    const denied = await bannerMedia(action, artwork)
    assert.equal(denied.code, 403)
    assert.equal(denied.data.permission, 'store-settings-edit')
  }
  await grant(['store-settings-edit'])
  for (const invalid of [
    { ...artwork, slot: 'video' }, { ...clip, slot: 'mobile' }, { ...artwork, slot: 'other' },
    { ...artwork, content_type: 'image/svg+xml' }, { ...clip, content_type: 'video/quicktime' },
    { ...artwork, content_length: 10 * 1024 ** 2 + 1 }, { ...clip, content_length: 50 * 1024 ** 2 + 1 },
    { ...artwork, bytes: 'base64' }, { ...clip, width: 42 }, { ...clip, filename: '../clip.mp4' },
  ]) assert.equal((await bannerMedia('prepare', invalid)).code, 400)
  assert.equal((await bannerMedia('prepare', { ...artwork, content_type: 'image/gif' })).code, 200)
  for (const body of [artwork, clip]) {
    const { upload_ticket } = (await bannerMedia('prepare', body)).data
    const receipt = { kind: body.kind, slot: body.slot, upload_ticket }
    for (const override of [
      { MEDUSA_MEDIA_PROVIDER: 'local' }, { MEDUSA_MEDIA_PROVIDER: 'cos' }, { R2_BUCKET: '' },
      { R2_PUBLIC_URL: 'https://other.example' }, { R2_PREFIX: 'c365/medusa/' }, { R2_ENDPOINT: 'https://other.example' },
    ]) {
      process.env = { ...env, ...override }
      assert.equal((await bannerMedia('prepare', body)).code, 503)
      assert.equal((await bannerMedia('complete', receipt)).code, 503)
    }
    process.env = { ...env }
  }
  const event = events.find(row => row.status_code === 200)
  assert.equal(event.actor_id, 'alice')
  assert.equal(event.resource_type, 'banners')
  assert.equal(event.cli_command, 'banner upload')
  assert.doesNotMatch(JSON.stringify(events), /upload_ticket|X-Amz-|banner-pc.webp/)
})

for (const body of [artwork, clip]) test('banner ' + body.kind + ' binds R2 PUT and immutable publication to actor and slot', async t => {
  setup(t)
  const bob = (permission: string) => pg.query("UPDATE d4u_staff_direct_grant SET permissions=$1 WHERE open_id='bob'", [[permission]])
  await grant(['store-settings-edit'])
  await bob('store-settings-edit')
  t.after(async () => { await grant(['products']); await bob('products') })
  t.mock.method(auditQueue, 'add', () => {})
  const { kind, slot, content_type } = body
  const image = kind === 'image'
  const signed = (await bannerMedia('prepare', body)).data
  const url = new URL(signed.upload_url)
  assert.equal(signed.method, 'PUT')
  assert.equal(url.origin, env.R2_ENDPOINT)
  assert.ok(url.pathname.startsWith('/test-direct/test_c365/medusa/' + (image ? 'pending-media/' : 'pending-video/')))
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host')
  assert.equal(url.searchParams.get('X-Amz-Expires'), '300')
  const receipt = { kind, slot, upload_ticket: signed.upload_ticket }
  const denial = image ? 403 : 400
  assert.equal((await bannerMedia('complete', receipt, two)).code, denial)
  assert.equal((await bannerMedia('complete', { ...receipt, slot: image ? 'mobile' : 'pc-video' })).code, denial)
  assert.equal((await bannerMedia('complete', { ...receipt, upload_ticket: 'x' + signed.upload_ticket })).code, denial)
  process.env = { ...env, BUSINESS_ENVIRONMENT: 'production', STOREFRONT_URL: 'https://www.365d4u.com' }
  assert.equal((await bannerMedia('complete', receipt)).code, denial)
  const production = (await bannerMedia('prepare', body)).data
  assert.ok(new URL(production.upload_url).pathname.startsWith('/test-direct/c365/medusa/pending-'))
  process.env = { ...env }
  let valid = false
  const copies: string[] = []
  t.mock.method(S3Client.prototype, 'send', async (cmd: any) => {
    const file = { ContentLength: 64, ContentType: content_type, ETag: '"asset"' }
    if (cmd instanceof HeadObjectCommand) {
      if (!cmd.input.Key?.includes('pending-')) throw { $metadata: { httpStatusCode: 404 } }
      return file
    }
    if (cmd instanceof GetObjectCommand) {
      if (!cmd.input.Key?.includes('pending-')) return {}
      const header = Buffer.alloc(image ? 32 : 12)
      assert.equal(cmd.input.Range, 'bytes=0-' + (header.length - 1))
      if (valid) header.write(image ? 'RIFF....WEBP' : '....ftypisom')
      return { ...file, ContentLength: header.length, ContentRange: 'bytes 0-' + (header.length - 1) + '/64',
        Body: { transformToByteArray: async () => header } }
    }
    if (cmd instanceof CopyObjectCommand) {
      assert.equal(cmd.input.CopySourceIfMatch, file.ETag)
      assert.equal(cmd.input.ContentType, content_type)
      assert.match(cmd.input.CacheControl!, /immutable/)
      copies.push(cmd.input.Key!)
    }
    return {}
  })
  assert.equal((await bannerMedia('complete', receipt)).code, 400)
  assert.equal(copies.length, 0)
  valid = true
  const fresh = (await bannerMedia('prepare', body)).data
  const result = await bannerMedia('complete', { kind, slot, upload_ticket: fresh.upload_ticket })
  assert.equal(result.code, 200)
  assert.equal(copies.length, 1)
  assert.equal(result.data.url, 'https://img.3654u.top/' + copies[0])
  assert.ok(validAdminMediaUrl(result.data.url))
  assert.match(copies[0], image ? /^test_c365\/medusa\/banner-pc-[\w-]+\.webp$/ : /^test_c365\/medusa\/video-[\w-]+\.mp4$/)
})
