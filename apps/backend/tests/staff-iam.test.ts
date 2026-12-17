import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, hkdfSync, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import cookies from 'cookie-parser'
import session from 'express-session'
import { createMedusaContainer } from '@medusajs/framework/utils'
import { asValue } from '@medusajs/framework/awilix'
import { configManager } from '@medusajs/framework/config'
import loadApi from '@medusajs/medusa/loaders/api'
import { register } from '../instrumentation'
import { POST as saveAccess } from '../src/api/admin/staff-access/route'
import { runtimeIssues } from '../src/lib/runtime-preflight'
import { redactWooUrl, registerWooLogRedaction } from '../src/lib/woocommerce-logging'
import { database, sha256 } from '../src/modules/payment-shared/security'
import { Migration20261214150000 as Migration } from '../src/modules/staff-iam/migrations/Migration20261214150000'
import { Migration20261214210000 as LifetimeMigration } from '../src/modules/staff-iam/migrations/Migration20261214210000'
import { Migration20261216210000 as ConsoleMigration } from '../src/modules/staff-iam/migrations/Migration20261216210000'
import { iamConfig, iamIssues, passwordEnabled } from '../src/modules/staff-iam/config'
import { createClient, IamUnavailableError } from '../src/modules/staff-iam/client'
import { isTrustedConsoleBff, safeConsoleReturn, safeReturn } from '../src/modules/staff-iam/http'
import { randomToken, seal, open, validateSession } from '../src/modules/staff-iam/sessions'
import { safeAvatarUrl } from '../src/modules/staff-iam/store'
import { fixture } from './customization-fixture'
import { nativeReadFixture } from './order-center-fixture'

const prefix = '/auth/staff/iam'
const revokePath = '/api/internal/iam/session-revoked'
const admin = '/admin/staff-access', me = admin+'/me'
const avatar = 'https://images.test/feishu/avatar.jpg?size=120'
const unsafeAvatars = ['javascript:alert(1)','http://images.test/avatar','https://user:pass@images.test/x',
  'https://user@images.test','https://:pass@images.test','https://','https:/bad',avatar.padEnd(2049,'x')]
const makeEnv = (origin: string, backend: string) => ({
  STAFF_IAM_ENABLED: 'true', IAM_ISSUER: origin+'/api/auth', IAM_ORIGIN: origin,
  IAM_CLIENT_ID: randomUUID(), IAM_CLIENT_SECRET: randomToken(), IAM_RESOURCE: backend+'/resource',
  IAM_INTERNAL_RESOURCE: origin+'/internal', IAM_REDIRECT_URI: backend+prefix+'/callback',
  IAM_SCOPES: 'openid profile email fixture:access offline_access', STAFF_IAM_TOKEN_ENCRYPTION_KEY: randomToken(),
  STAFF_IAM_BOOTSTRAP_SUPER_ADMIN_SUBJECTS: '["first"]', STAFF_IAM_REVOKE_SECRET: randomToken(),
  STAFF_IAM_LOGOUT_REDIRECT_URI: backend+'/app/login', COOKIE_SECRET: randomToken(), JWT_SECRET: randomToken(),
  FEISHU_ENABLED: 'true', FEISHU_DEFAULT_ROLE: 'invoice', STAFF_PASSWORD_LOGIN_ENABLED: '',
  DATABASE_URL: 'postgres://local-staff-iam-fixture', NODE_ENV: 'test',
})

test('avatar URLs require credential-free HTTPS and at most 2048 characters', () => {
  for (const value of [null,undefined,{},'',...unsafeAvatars]) assert.equal(safeAvatarUrl(value),null)
  for (const value of [avatar,avatar.padEnd(2048,'x')]) assert.equal(safeAvatarUrl(value),value)
})

test('staff-only configuration and projection boundaries', () => {
  const env = makeEnv('https://issuer.test','https://backend.test')
  assert.deepEqual(iamIssues(env,true),[])
  for (const key of ['IAM_ISSUER','IAM_RESOURCE','IAM_INTERNAL_RESOURCE','IAM_SCOPES','IAM_CLIENT_ID',
    'IAM_CLIENT_SECRET','IAM_REDIRECT_URI','STAFF_IAM_TOKEN_ENCRYPTION_KEY'])
    assert(runtimeIssues({ ...env, NODE_ENV:'production', [key]:'' }).includes(key))
  for (const value of ['http://iam.test','https://user@iam.test','https://iam.test/','https://iam.test?q','https://iam.test#x'])
    assert.throws(() => iamConfig({ ...env,IAM_ISSUER:value }))
  for (const value of ['short',env.COOKIE_SECRET,env.JWT_SECRET])
    assert.throws(() => iamConfig({ ...env,STAFF_IAM_TOKEN_ENCRYPTION_KEY:value }))
  assert.throws(() => iamConfig({ ...env,IAM_ORIGIN:'https://origin.test/path' }))
  assert.throws(() => iamConfig({ ...env,IAM_RESOURCE:env.IAM_ISSUER }))
  assert.throws(() => iamConfig({ ...env,STAFF_IAM_BOOTSTRAP_SUPER_ADMIN_SUBJECTS:'[1]' }))
  const { key } = iamConfig({ ...env,STAFF_IAM_TOKEN_ENCRYPTION_KEY:'' })
  const value = randomToken(), encrypted = seal(key,'access:1',value)
  assert.notEqual(encrypted,seal(key,'access:1',value))
  assert.equal(open(key,'access:1',encrypted),value)
  for (const aad of ['access:2','refresh:1']) assert.throws(() => open(key,aad,encrypted))
  assert.equal(redactWooUrl(prefix+'/callback?code='+value+'&state=anything'),prefix+'/callback')
})

test('console configuration requires an exact origin, independent BFF secret and valid logout URL', () => {
  const env = makeEnv('https://issuer.test','https://backend.test')
  const origin = 'https://admin.365d4u.com'
  const development = { ...env,STAFF_CONSOLE_ORIGIN:'http://localhost:3002' }
  const production = { ...env,STAFF_CONSOLE_ORIGIN:origin,NODE_ENV:'production' }
  assert.equal(iamConfig(env).consoleBffSecret,undefined)
  const derived = iamConfig(development)
  assert.equal(derived.consoleBffSecret,Buffer.from(hkdfSync('sha256',derived.key,'',
    'd4u/staff-iam-console-bff/v1',32)).toString('base64url'))
  assert.equal(derived.consoleBasePath,'')
  assert.equal(derived.consoleBaseUrl,development.STAFF_CONSOLE_ORIGIN)
  assert.equal(derived.consoleLogoutRedirect,development.STAFF_CONSOLE_ORIGIN+'/login')
  assert.deepEqual(iamIssues(development,true),['STAFF_CONSOLE_BFF_SECRET'])
  assert(runtimeIssues(production).includes('STAFF_CONSOLE_BFF_SECRET'))
  assert.throws(() => iamConfig(production))
  assert.throws(() => iamConfig({ ...development,BUSINESS_ENVIRONMENT:'production' }))
  for (const value of [origin+'/',origin+'/path',origin+'?a',origin+'#a','bad','https://a@b.test','http://admin.test'])
    assert(iamIssues({ ...env,STAFF_CONSOLE_ORIGIN:value },false).includes('STAFF_CONSOLE_ORIGIN'))
  for (const value of ['bad','http://admin.test/login',origin+'/login?x','https://a@b.test/login'])
    assert(iamIssues({ ...development,STAFF_CONSOLE_LOGOUT_REDIRECT_URI:value },false)
      .includes('STAFF_CONSOLE_LOGOUT_REDIRECT_URI'))
  for (const config of [development,production]) {
    for (const secret of [' '.repeat(40),'x'.repeat(31),env.JWT_SECRET,' '+env.COOKIE_SECRET,env.STAFF_IAM_TOKEN_ENCRYPTION_KEY])
      assert.throws(() => iamConfig({ ...config,STAFF_CONSOLE_BFF_SECRET:secret }))
    const explicit = iamConfig({ ...config,STAFF_CONSOLE_BFF_SECRET:'x'.repeat(32),
      STAFF_CONSOLE_LOGOUT_REDIRECT_URI:origin+'/signed-out' })
    assert.equal(explicit.consoleBffSecret,'x'.repeat(32))
    assert.equal(explicit.consoleLogoutRedirect,origin+'/signed-out')
  }
})

test('console base paths are optional, bounded and validated independently of the origin', () => {
  const origin = 'https://testmedusa.365d4u.com'
  const env = makeEnv('https://issuer.test',origin)
  const enabled = { ...env,STAFF_CONSOLE_ORIGIN:origin,STAFF_CONSOLE_BFF_SECRET:randomToken() }
  for (const path of ['','/test-admin','/Team_1/ops-2','/'+'a'.repeat(63)]) {
    const config = iamConfig({ ...enabled,STAFF_CONSOLE_BASE_PATH:path })
    assert.equal(config.consoleOrigin,origin)
    assert.equal(config.consoleBasePath,path)
    assert.equal(config.consoleBaseUrl,origin+path)
    assert.equal(config.consoleLogoutRedirect,origin+path+'/login')
  }
  const pathOnly = { STAFF_CONSOLE_BASE_PATH:'/test-admin' }
  const disabled = iamConfig({ ...env,...pathOnly })
  assert.equal(disabled.consoleBaseUrl,undefined)
  assert.equal(disabled.consoleLogoutRedirect,undefined)
  assert.deepEqual(iamIssues({ ...enabled,...pathOnly,STAFF_CONSOLE_ORIGIN:origin+'/test-admin' },true),
    ['STAFF_CONSOLE_ORIGIN'])
  assert.equal(iamConfig({ ...enabled,...pathOnly,STAFF_CONSOLE_LOGOUT_REDIRECT_URI:origin+'/bye' })
    .consoleLogoutRedirect,origin+'/bye')
  for (const path of ['/','test-admin','/admin/','//admin','/a//b','/a/../b','/a.b','/a?b','/a#b','/a@b',
    '/a\\b',' /a','/a ','/a\n','/a%20b','/管理','/'+'a'.repeat(64)]) {
    for (const settings of [{},env,enabled])
      assert.deepEqual(iamIssues({ ...settings,STAFF_CONSOLE_BASE_PATH:path },true),['STAFF_CONSOLE_BASE_PATH'],path)
  }
})

test('BFF trust requires a matching key and origin, allowing absent origins for reads only', () => {
  const origin = 'http://localhost:3002', secret = randomToken()
  const env = makeEnv('https://issuer.test','https://backend.test')
  const config = iamConfig({ ...env,STAFF_CONSOLE_ORIGIN:origin,STAFF_CONSOLE_BFF_SECRET:secret })
  const trusted = (method:string,from?:string,key?:string,settings=config) => isTrustedConsoleBff({
    method,get(name:string) { return name === 'origin' ? from : key },
  } as any,settings)
  for (const method of ['GET','HEAD','POST','PUT','PATCH','DELETE']) {
    assert(trusted(method,origin,secret))
    assert.equal(trusted(method,undefined,secret),['GET','HEAD'].includes(method))
    assert(!trusted(method,'https://other.test',secret))
    assert(!trusted(method,origin,secret,iamConfig(env)))
    for (const key of [undefined,'short',randomToken(),'é'.repeat(secret.length)]) assert(!trusted(method,origin,key))
  }
})

test('console return paths exclude external, login, API and encoded redirects', () => {
  for (const path of ['/','/?tab=1','/orders?page=2#open','/staff-access','/login-history','/apiary','/orders/%E4%B8%AD'])
    assert.equal(safeConsoleReturn(path),path)
  for (const value of [null,{},['/orders'],0,'','relative','https://elsewhere.test','//other','/\\other','/a//b',
    '/a/ b','/a\nb','/a\x00b','/a\x7fb','/%2fother','/%5Cother','/a?next=%2F','/#%5c','/a%20b','/%09',
    '/%0D%0A','/%7f','/%252Fother','/%255cother','/bad%','/login','/login?x','/login#x','/LOGIN/','/%6cogin',
    '/api','/api/auth','/API/me','/a/../api/x','/a/%2e%2e/login','/%61pi/logout','/x?next=//evil'])
    assert.equal(safeConsoleReturn(value),'/',String(value))
})

test('persistent IAM cookie lifetime is a bounded integer in all environments', () => {
  const env = makeEnv('https://issuer.test','https://backend.test')
  assert.equal(iamConfig(env).cookieMaxAgeMs,2592000000)
  for (const age of ['300','7776000'])
    assert.equal(iamConfig({ ...env,STAFF_IAM_COOKIE_MAX_AGE_SECONDS:age }).cookieMaxAgeMs,Number(age)*1000)
  for (const production of [true,false]) {
    for (const age of ['','0','-1','299','7776001','600.5','1e3','Infinity','300s',' 600']) {
      assert(iamIssues({ ...env,STAFF_IAM_COOKIE_MAX_AGE_SECONDS:age },production)
        .includes('STAFF_IAM_COOKIE_MAX_AGE_SECONDS'))
    }
  }
})

test('IAM key derivation trims the configured secret and falls back only outside production', () => {
  const env = makeEnv('https://issuer.test','https://backend.test')
  const blank = { ...env,STAFF_IAM_TOKEN_ENCRYPTION_KEY:'   ',COOKIE_SECRET:'  '+env.COOKIE_SECRET+'  ' }
  assert.deepEqual(iamConfig(blank).key,iamConfig({ ...env,STAFF_IAM_TOKEN_ENCRYPTION_KEY:'' }).key)
  assert.throws(() => iamConfig({ ...blank,NODE_ENV:'production' }))
  assert.deepEqual(iamConfig({ ...env,STAFF_IAM_TOKEN_ENCRYPTION_KEY:' '+env.STAFF_IAM_TOKEN_ENCRYPTION_KEY+' ' }).key,
    iamConfig(env).key)
})

test('IAM return paths allow queries and fragments at the app root and stay inside /app', () => {
  for (const path of ['/app','/app?tab=1','/app#orders','/app/products?page=2',
    '/app/orders','/app/order-center','/app/staff-access','/app/custom-orders'])
    assert.equal(safeReturn(path),path)
  for (const path of ['//evil.com','https://elsewhere','/app@evil.com','/app//evil','/app/../admin',
    '/app/%2e%2e/admin','/app/\\evil','/app/\r','/app/%0a','/app?x=//evil','/app?x=%5c','/app#%2f'])
    assert.equal(safeReturn(path),'/app/order-center')
})

const staffTables = `CREATE TABLE "user"(id text PRIMARY KEY,email text,first_name text,last_name text,
  created_at timestamptz DEFAULT now(),deleted_at timestamptz);
  CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
  CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL`

if (process.env.STAFF_IAM_TEST_PG_URL) test('PG17 concurrent IAM creation, binding and user edits respect committed staff grants',async t => {
  const url = new URL(process.env.STAFF_IAM_TEST_PG_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.equal(url.search,'')
  assert.ok(!['','5432','8432'].includes(url.port))
  const schema = 'staff_iam_'+randomUUID().replace(/-/g,'')
  url.searchParams.set('options','-c search_path='+schema)
  url.searchParams.set('application_name',schema)
  const original = { ...process.env }
  // Four writers, the gate and a lock observer need independent connections.
  Object.assign(process.env,{ DATABASE_URL:url.href,STAFF_IAM_ENABLED:'true',IAM_ISSUER:'local',PG_RAW_POOL_MAX:'6' })
  const db = database(url.href)
  t.after(async () => {
    process.env = original
    try { await db.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE') } finally { await db.end() }
  })
  assert.match((await db.query('SHOW server_version')).rows[0].server_version,/^17\./)
  await db.query('CREATE SCHEMA '+schema)
  await db.query(staffTables)
  const migration = new Migration(null!,null!)
  await migration.up()
  for (const sql of migration.getQueries()) await db.query(String(sql))
  await db.query(`INSERT INTO "user"(id) VALUES ('sam'),('wilson'),('usr_ada');
    INSERT INTO d4u_content_record(id,key,payload) VALUES
      ('sam','staff:sam','{"enabled":true,"super_admin":true}'),
      ('wilson','staff:wilson','{"enabled":true,"super_admin":true}');
    INSERT INTO d4u_staff_iam_binding(id,issuer,subject,display_name) VALUES
      ('luna','local','luna','Luna'),('other','local','other','Other')`)
  const createUsers = t.mock.fn(async () => assert.fail('No account should be created'))
  async function post(actor_id: string, body: object) {
    const scope = { resolve:() => ({ createUsers }) }
    const res = { statusCode:200,status(code: number) { this.statusCode=code; return this },
      json(data: any) { return { status:this.statusCode,data } } }
    return saveAccess({ scope,auth_context:{ actor_id },body },res)
  }
  const ada = { user_id:'usr_ada',enabled:true,pages:['orders','custom-orders','tracking'],
    custom_order_role:'finance',create_invoices:true,manage_payment_limit:true }
  const initial = await post('sam',ada)
  assert.equal(initial.status,200)
  const expected_grant_updated_at = initial.data.grant.updated_at
  const edit = { user_id:ada.user_id,pages:[],expected_grant_updated_at }
  const draft = { iam_binding_id:'luna',pages:[],create_new_user:true,expected_binding_user_id:null }

  // Hold Sam at the grant upsert with both row locks held. Observe the actual
  // lock waits so the other three transactions start before Sam commits.
  async function waitForLocks(count: number) {
    const deadline = Date.now()+5000
    while (Date.now()<deadline) {
      const { rows } = await db.query(`SELECT pid FROM pg_stat_activity
        WHERE application_name=$1 AND wait_event_type='Lock'`,[schema])
      if (rows.length === count) return
      await new Promise(resolve => setTimeout(resolve,10))
    }
    assert.fail('Expected '+count+' blocked staff writers')
  }
  const gate = await db.connect()
  const writes: ReturnType<typeof post>[] = []
  try {
    await gate.query('BEGIN')
    await gate.query('LOCK TABLE d4u_content_record IN SHARE MODE')
    writes.push(post('sam',{ ...ada,iam_binding_id:'luna',expected_binding_user_id:null,expected_grant_updated_at }))
    await waitForLocks(1)
    writes.push(post('wilson',draft),post('wilson',edit),post('wilson',{ ...edit,iam_binding_id:'other' }))
    await waitForLocks(4)
  } finally {
    await gate.query('ROLLBACK')
    gate.release()
  }
  const [sam,...conflicts] = await Promise.all(writes)
  assert.equal(sam.status,200)
  assert.notEqual(sam.data.grant.updated_at,expected_grant_updated_at)
  for (const result of conflicts) {
    assert.equal(result.status,409)
    assert.equal(result.data.code,'STAFF_ACCESS_CONFLICT')
  }
  assert.equal(createUsers.mock.callCount(),0)
  assert.deepEqual((await db.query('SELECT id,user_id FROM d4u_staff_iam_binding ORDER BY id')).rows,
    [{ id:'luna',user_id:'usr_ada' },{ id:'other',user_id:null }])
  const saved = (await db.query("SELECT payload FROM d4u_content_record WHERE key='staff:usr_ada'")).rows[0].payload
  assert.deepEqual(saved.pages,ada.pages)
  assert.deepEqual(saved,{ ...initial.data.grant,updated_at:sam.data.grant.updated_at })
  const audits = (await db.query("SELECT payload FROM d4u_content_record WHERE key LIKE 'staff-audit:%'")).rows
  assert.equal(audits.length,2)
  assert.deepEqual(audits.find(row => row.payload.iam_binding_id === 'luna')?.payload.previous,initial.data.grant)
})

test('365D IAM with the real Medusa file router, isolated user module and PGlite',async t => {
  const original = { ...process.env }
  t.after(() => { process.env = original })
  const { pg, rt } = await fixture()
  t.after(() => pg.close())
  await pg.exec(staffTables)
  await nativeReadFixture(pg)
  async function migrate(direction: 'up'|'down') {
    const migrations = [new Migration(null!,null!),new LifetimeMigration(null!,null!),new ConsoleMigration(null!,null!)]
    for (const migration of direction === 'up' ? migrations : migrations.reverse()) {
      await migration[direction]()
      for (const sql of migration.getQueries()) await pg.query(String(sql))
    }
  }
  await migrate('up')
  const listen = async (app: express.Express) => {
    const server = app.listen(0,'127.0.0.1')
    await once(server,'listening')
    t.after(() => { server.closeAllConnections(); server.close() })
    return 'http://127.0.0.1:'+(server.address() as AddressInfo).port
  }
  const upstream = express(), app = express()
  const origin = await listen(upstream), base = await listen(app)
  const env = makeEnv(origin,base)
  delete process.env.STAFF_IAM_COOKIE_MAX_AGE_SECONDS
  delete process.env.STAFF_CONSOLE_ORIGIN
  delete process.env.STAFF_CONSOLE_BASE_PATH
  delete process.env.STAFF_CONSOLE_BFF_SECRET
  delete process.env.STAFF_CONSOLE_LOGOUT_REDIRECT_URI
  Object.assign(process.env,env)
  const config = iamConfig()
  const codes = new Map<string,URLSearchParams>(), users = new Map<string,any>()
  const machines = new Set<string>(), refreshes = new Map<string,string>()
  const sensitive = [env.IAM_CLIENT_SECRET,env.STAFF_IAM_TOKEN_ENCRYPTION_KEY,env.STAFF_IAM_REVOKE_SECRET]
  let subject = 'first', mode = '', discovery = '', machineError = 0, renewable = false
  let lifetime = 3600, localSessionExpiresAt: string | undefined
  let image: string | null = null, avatarError = false
  let beforeValidate: (() => Promise<void>) | undefined
  let refreshError: number | 'offline' | 'timeout' | 'malformed' = 0
  let validations = 0, grants = 0, exchanges = 0, rotations = 0, appRequests = 0
  upstream.use(express.urlencoded({ extended:false }),express.json())
  upstream.get('/.well-known/openid-configuration',(_req,res) => {
    res.json({ issuer:discovery === 'issuer' ? origin : config.issuer,
      code_challenge_methods_supported: discovery === 'plain' ? ['plain'] : ['S256'],
      authorization_endpoint:config.issuer+'/authorize',
      token_endpoint:discovery === 'endpoint' ? 'https://elsewhere.invalid/token' : config.issuer+'/token',
      end_session_endpoint:config.issuer+'/end' })
  })
  upstream.post('/api/auth/token',(req,res) => {
    const b = req.body
    if (!req.is('application/x-www-form-urlencoded') || b.client_id !== config.clientId || b.client_secret !== config.clientSecret)
      return res.sendStatus(401)
    const access_token = randomToken(), token = { access_token,token_type:'Bearer',expires_in:lifetime }
    sensitive.push(access_token)
    if (b.grant_type === 'client_credentials') {
      grants++
      if (machineError) return res.set('X-Retry-After','60').sendStatus(machineError)
      if (b.resource !== config.internalResource || b.scope !== 'iam:token:validate') return res.sendStatus(403)
      machines.add(access_token)
      return res.json(token)
    }
    if (b.resource !== config.resource) return res.sendStatus(400)
    if (b.grant_type === 'refresh_token') {
      rotations++
      if (refreshError === 'offline') return req.socket.destroy()
      if (refreshError === 'timeout') return
      if (refreshError === 'malformed') return res.send('invalid')
      if (refreshError) return res.sendStatus(refreshError)
      const prior = refreshes.get(b.refresh_token)
      refreshes.delete(b.refresh_token)
      if (!prior || mode === 'refresh-denied') return res.status(400).json({ error:'invalid_grant' })
      users.set(access_token,{ ...users.get(prior),expiresAt:new Date(Date.now()+lifetime*1000).toISOString() })
    } else {
      exchanges++
      const params = codes.get(b.code)
      codes.delete(b.code)
      if (b.grant_type !== 'authorization_code' || !params || params.get('resource') !== b.resource ||
        params.get('redirect_uri') !== b.redirect_uri || b.redirect_uri !== process.env.IAM_REDIRECT_URI ||
        !/^[\w-]{43}$/.test(b.code_verifier) ||
        params.get('code_challenge') !== createHash('sha256').update(b.code_verifier).digest('base64url'))
        return res.sendStatus(400)
      sensitive.push(b.code_verifier)
      users.set(access_token,{ subject,sessionId:randomUUID(),clientId:config.clientId,authorizationMode:'application',
        administrator:'super-admin',scopes:config.scopes.split(' '),expiresAt:new Date(Date.now()+lifetime*1000).toISOString(),
        user:{ name:'Same name',email:null,image }, upstreamIdentity:{ provider:'feishu',subject:'open-'+subject } })
    }
    if (!renewable) return res.json(token)
    const refresh_token = randomToken()
    sensitive.push(refresh_token)
    refreshes.set(refresh_token,access_token)
    res.json({ ...token,refresh_token })
  })
  upstream.post('/api/auth/iam/token/validate',async (req,res) => {
    validations++
    await beforeValidate?.()
    const { token,resource,includeApplications } = req.body
    if (!machines.has(req.get('authorization')?.slice(7) ?? '')) return res.sendStatus(401)
    if (mode === 'offline') return req.socket.destroy()
    if (mode === 'timeout') return
    if (mode === 'malformed') return res.send('invalid')
    if (Number(mode)) return res.set('Retry-After','60').sendStatus(Number(mode))
    if (includeApplications) appRequests++
    const data = structuredClone(users.get(token))
    if (data) {
      data.localSessionExpiresAt = localSessionExpiresAt
      if (mode === 'legacy') delete data.authorizationMode
      if (mode === 'iam') data.authorizationMode = 'iam'
      if (mode === 'schema') delete data.sessionId
      if (mode === 'expired') data.expiresAt = new Date(0).toISOString()
      if (['subject','clientId','sessionId'].includes(mode)) data[mode] = 'other'
      if (includeApplications) data.applications = [{ id:'fixture',name:'Test',url:'https://launch.test',
        logoUrl:null,current:true,token }]
    }
    res.json({ issuer:mode === 'issuer' ? origin : config.issuer, data:
      resource !== config.resource || mode === 'invalid' || !data ? null : data })
  })

  const query = pg.query.bind(pg)
  const dbQuery = t.mock.method(database(env.DATABASE_URL),'query',query)
  // PGlite has one connection. Queue transactions as PostgreSQL would for
  // competing requests locking the same session row.
  let available = Promise.resolve()
  let checkedOut = false
  const transactionQuery = t.mock.fn(query)
  t.mock.method(database(env.DATABASE_URL),'connect',async () => {
    const previous = available
    let release!: () => void
    available = new Promise<void>(done => { release = done })
    await previous
    checkedOut = true
    return { query:transactionQuery,release() { checkedOut=false; release() } }
  })
  const scope = createMedusaContainer()
  const logs: string[] = []
  const log = (...args: unknown[]) => logs.push(String(args))
  const avatars = new Map<string,string>()
  const created = new Map<string,string | undefined>()
  const updates: { id: string, avatar_url: string, checkedOut: boolean }[] = []
  const services = {
    configModule:configManager.loadConfig({ projectConfig:{ projectConfig:{ http:{
      jwtSecret:env.JWT_SECRET,cookieSecret:env.COOKIE_SECRET,adminCors:base,storeCors:base,authCors:base,
    } } },baseDir:process.cwd() }),
    logger:{ debug:log,warn:log,error:log,info:log },customizationRuntime:rt,
    auth:{ async listProviderIdentities(){return []},async authenticate(){return {success:false,error:'fixture'}} },
    user:{
      async createUsers({email,first_name,avatar_url}) {
        const id = 'user_'+randomUUID()
        await pg.query('INSERT INTO "user"(id,email,first_name) VALUES($1,$2,$3)',[id,email,first_name])
        created.set(id,avatar_url)
        if (avatar_url) avatars.set(id,avatar_url)
        return { id }
      },
      async updateUsers({id,avatar_url}) {
        updates.push({id,avatar_url,checkedOut})
        if (avatarError) throw new Error('avatar unavailable')
        avatars.set(id,avatar_url)
        return { id,avatar_url }
      },
    },
    async remoteQuery(input) {
      if (input.entryPoint === 'orders') return { rows:[],metadata:{ count:0,skip:0,take:20 } }
      const id = input.__value.user.__args.id
      return [{ id,avatar_url:avatars.get(id) ?? null }]
    },
  }
  for (const [key,value] of Object.entries(services)) scope.register(key,asValue(value))
  registerWooLogRedaction()
  app.use(require('morgan')(':url :referrer',{ stream:{ write:log } }))
  app.use(cookies(),session({ secret:env.COOKIE_SECRET,resave:true,saveUninitialized:false }))
  let onArrival: (() => void) | undefined
  app.use((req:any,_res,next) => { req.scope=scope; onArrival?.(); next() })
  app.get('/fixture/check/session',(req:any,res) => res.sendStatus(req.session.auth_context ? 200 : 401))
  app.get('/fixture/check/customer',(req:any,res) => res.json(req.session.auth_context ?? null))
  app.get('/fixture/customer',(req:any,res) => {
    req.session.auth_context = { actor_id:'cus_fixture',actor_type:'customer',auth_provider:'customer-emailpass' }
    res.sendStatus(200)
  })
  app.get('/fixture/:provider',(req:any,res) => {
    req.session.auth_context = { actor_id:adminId, actor_type:'user',auth_provider:req.params.provider }
    res.sendStatus(200)
  })
  register()
  await loadApi({ app,container:scope as any,plugins:[{ resolve:resolve('src'),name:'app',id:'app',version:'0.0.1',options:{} }] })
  let adminId = ''
  const cookie = (res: Response, name: string) => res.headers.getSetCookie().find(c => c.startsWith(name+'='))?.split(';')[0] ?? ''
  async function request(path: string, status: number | number[], jar = '', body?: any, headers: Record<string,string> = {}) {
    const res = await fetch(base+path,{ redirect:'manual',headers:{ cookie:jar,'content-type':'application/json',...headers },
      method: body !== undefined ? 'POST':'GET',body:typeof body === 'string' ? body : JSON.stringify(body) })
    const text = await res.text()
    if (Array.isArray(status)) assert(status.includes(res.status),path.split('?')[0]+' status '+res.status)
    else assert.equal(res.status,status,path.split('?')[0]+' status')
    if (path.startsWith(prefix) || path === revokePath) {
      assert.equal(res.headers.get('cache-control'),'private, no-store')
      assert.equal(res.headers.get('referrer-policy'),'no-referrer')
    }
    for (const secret of sensitive) assert(![text,...res.headers.values()].join(' ').includes(secret),'private data in response')
    return { res,location:res.headers.get('location'),data:text.startsWith('{') ? JSON.parse(text) : null }
  }
  async function begin(paramsQuery = 'returnTo=/app/products') {
    const { res,location } = await request(prefix+'/start?reauth=1&'+paramsQuery,302)
    const params = new URL(location!).searchParams
    assert.equal(params.get('response_type'),'code')
    assert.equal(params.get('client_id'),config.clientId)
    assert.equal(params.get('redirect_uri'),process.env.IAM_REDIRECT_URI)
    assert.equal(params.get('resource'),config.resource)
    assert.equal(params.get('scope'),config.scopes)
    assert.equal(params.get('code_challenge_method'),'S256')
    assert.equal(params.get('prompt'),'login')
    assert.equal(params.get('max_age'),'0')
    assert.match(res.headers.get('set-cookie')!,process.env.IAM_REDIRECT_URI!.startsWith('https:')
      ? /HttpOnly; Secure; SameSite=Lax/ : /HttpOnly; SameSite=Lax/)
    const code = randomToken(),state = params.get('state')!
    codes.set(code,params)
    sensitive.push(code)
    return { path:prefix+'/callback?state='+state+'&code='+code,tx:cookie(res,'d4u_staff_iam_tx'),params,code,state }
  }
  const sidHeader = (res: Response) => res.headers.getSetCookie().find(c => c.startsWith('d4u_staff_iam_sid=')) ?? ''
  function checkAge(res: Response, seconds: number, tolerance = 0) {
    const header = sidHeader(res)
    assert(/^d4u_staff_iam_sid=[\w-]{43}; /.test(header))
    assert(header.includes('Path=/; Expires=') && header.includes('HttpOnly; SameSite=Lax'))
    const age = Number(/Max-Age=(\d+)/.exec(header)?.[1])
    assert(age > 0 && age <= seconds && age >= seconds-tolerance,`expected ${seconds}s ± ${tolerance}s, got ${age}s`)
  }
  async function login(who: string) {
    subject = who
    const { path,tx } = await begin()
    const { res,location } = await request(path,302,tx)
    assert.equal(location,'/app/products')
    if (!renewable) checkAge(res,lifetime,5)
    else if (localSessionExpiresAt) checkAge(res,Math.min(iamConfig().cookieMaxAgeMs/1000,
      Math.ceil((Date.parse(localSessionExpiresAt)-Date.now())/1000)),2)
    else checkAge(res,iamConfig().cookieMaxAgeMs/1000)
    return cookie(res,'d4u_staff_iam_sid')
  }

  await t.test('discovery rejects wrong issuer, missing S256, foreign endpoint',async () => {
    for (discovery of ['issuer','plain','endpoint']) await request(prefix+'/start',503)
    discovery = ''
  })
  await t.test('CSRF, expired/replayed state, code replay, PKCE, callback, audience and foreign client',async () => {
    const deny = async (path:string,jar:string,reason:string) => {
      const { res,location } = await request(path,302,jar)
      assert.equal(location,'/app/login?iam_error='+reason)
      assert.equal(cookie(res,'d4u_staff_iam_sid'),'')
      assert.equal(cookie(res,'d4u_staff_iam_tx'),'d4u_staff_iam_tx=')
    }
    const flow = await begin()
    await deny(flow.path+'&error=denied',flow.tx,'access_denied')
    await deny(flow.path,'','invalid_state')
    await deny(flow.path,flow.tx+'other','invalid_state')
    await deny(flow.path.replace(flow.state,'wrong'),flow.tx,'invalid_state')
    await pg.query("UPDATE d4u_staff_iam_login_state SET expires_at=now()")
    await deny(flow.path,flow.tx,'invalid_state')
    assert.equal(exchanges,0)
    for (const key of ['code_challenge','redirect_uri','resource']) {
      const failed = await begin()
      failed.params.set(key,'wrong')
      await deny(failed.path,failed.tx,'access_denied')
      await deny(failed.path,failed.tx,'invalid_state')
      const again = await begin()
      await deny(again.path.replace(again.code,failed.code),again.tx,'access_denied')
    }
    mode='clientId'
    const other = await begin()
    await deny(other.path,other.tx,'access_denied')
    mode=''
    assert.equal((await pg.query('SELECT * FROM d4u_staff_iam_binding')).rows.length,0)
  })
  image=avatar
  const root = await login('first')
  image=null
  await t.test('bootstrap and cookie-only access through native Medusa authentication and StaffGrant',async () => {
    const start = validations
    const current = (await request(me,200,root)).data
    assert.equal(current.grant.super_admin,true)
    assert.equal(current.auth_provider,'staff-iam')
    assert.equal(current.iam_profile.email,null)
    assert.equal(current.applications,undefined)
    assert.equal(appRequests,0)
    const listing = (await request(admin,200,root)).data
    adminId = listing.self
    assert.equal(listing.automatic,false)
    assert.match(listing.users[0].email,/^iam-.*@staff.invalid$/)
    assert.equal(listing.iam_identities[0].user_id,adminId)
    assert.equal(created.get(adminId),avatar)
    assert.deepEqual(updates,[{ id:adminId,avatar_url:avatar,checkedOut:false }])
    assert.deepEqual((await request('/admin/users/me',200,root)).data.user,{ id:adminId,avatar_url:avatar })
    assert.equal((await request('/admin/orders',200,root)).data.count,0)
    await request('/admin/order-center/orders',200,root)
    assert.equal(validations-start,5)
    const apps = (await request(me+'?include_applications=true',200,root)).data.applications
    assert.equal(apps[0].id,'fixture')
    assert.equal(appRequests,1)
    assert.equal(grants,1)
    assert(!cookie((await request(me,200,root)).res,'connect.sid'))
    await request(me,401)
  })

  const allocation = { enabled:true,super_admin:false,pages:['orders'],custom_order_role:'finance',
    create_invoices:false,manage_payment_limit:true }
  const same = { origin:base }
  await t.test('null email, pending allocation, CSRF, explicit binding, local grants and immediate denial',async () => {
    subject='employee'
    const flow = await begin()
    const pending = await request(flow.path,302,flow.tx)
    assert.equal(pending.location,'/app/login?iam_error=access_pending')
    assert(!cookie(pending.res,'d4u_staff_iam_sid'))
    const listing = (await request(admin,200,root)).data
    assert.equal(listing.users.length,1)
    const entry = listing.iam_identities.find(b => b.subject === subject)
    assert.equal(entry.email,null)
    assert.equal(entry.user_id,null)
    assert.equal(entry.grant,null)
    const body = { ...allocation,iam_binding_id:entry.id }
    await request(admin,403,root,body,{ origin:origin,referer:base+'/app' })
    await request(admin,403,root,body)
    await request(admin,401,'d4u_staff_iam_sid='+randomToken(),body)
    await request(admin,400,root,{ ...body,iam_binding_id:'missing' },same)
    await request(admin,400,root,{ ...body,user_id:adminId },same)
    const saved = (await request(admin,200,root,body,same)).data
    assert.notEqual(saved.user_id,adminId)
    const staff = await login(subject)
    const current = (await request(me,200,staff)).data
    assert.equal(current.grant.super_admin,false)
    assert.equal(current.grant.custom_order_role,'finance')
    assert.equal(current.grant.manage_payment_limit,true)
    await request(admin,403,staff)
    await request('/admin/orders',200,staff)
    await request('/admin/customers',403,staff)
    const update = { ...allocation,iam_issuer:config.issuer,iam_subject:subject,pages:[] }
    const edited = (await request(admin,200,root,update,{referer:base+'/app/staff-access'})).data
    assert.equal(edited.user_id,saved.user_id)
    await request('/admin/orders',403,staff)
    await request(admin,200,root,{ ...body,enabled:false },same)
    await request(me,403,staff)
    await pg.query('INSERT INTO "user"(id) VALUES ($1)',['existing'])
    await request(admin,200,root,{ ...body,user_id:'existing' },same)
    await request(me,401,staff)
    const rebound = await login(subject)
    assert.equal((await request('/admin/users/me',200,rebound)).data.user.id,'existing')
    await pg.query('UPDATE "user" SET deleted_at=now() WHERE id=$1',['existing'])
    await request(me,401,rebound)
    assert((await pg.query("SELECT 1 FROM d4u_content_record WHERE key LIKE 'staff-audit:%'")).rows.length>=5)
  })

  await t.test('staff access validates optional preconditions and returns 409 through the Medusa router',async () => {
    const iam = { ...allocation,iam_binding_id:'cas' }
    await pg.query(`INSERT INTO d4u_staff_iam_binding(id,issuer,subject,display_name,avatar_url)
      VALUES ('cas',$1,'cas','CAS',$2)`,[config.issuer,avatar])
    const post = async (status: number, body: object) => (await request(admin,status,root,body,same)).data
    for (const invalid of [
      { ...iam,create_new_user:'true' }, { ...iam,create_new_user:true,user_id:'' },
      { ...iam,expected_binding_user_id:0 }, { ...iam,expected_grant_updated_at:false },
      { ...allocation,user_id:adminId,expected_grant_updated_at:[] },
    ]) assert.equal((await post(400,invalid)).type,'invalid_data')
    const count = created.size
    const { user_id,grant } = await post(200,{ ...iam,user_id:null,create_new_user:true,expected_binding_user_id:null })
    const edit = { ...allocation,user_id,pages:['tracking'] }
    const updated = await post(200,{ ...edit,expected_grant_updated_at:grant.updated_at })
    assert.notEqual(updated.grant.updated_at,grant.updated_at)
    const avatarCount = updates.length
    for (const stale of [
      { ...iam,create_new_user:true },
      { ...iam,expected_binding_user_id:null },
      { ...iam,expected_binding_user_id:'other' },
      { ...iam,expected_binding_user_id:user_id,expected_grant_updated_at:grant.updated_at },
      { ...edit,pages:[],expected_grant_updated_at:grant.updated_at },
      { ...edit,pages:[],expected_grant_updated_at:null },
    ]) {
      const error = await post(409,stale)
      assert.equal(error.type,'conflict')
      assert.equal(error.code,'STAFF_ACCESS_CONFLICT')
      assert.ok(error.message)
    }
    assert.equal(created.size,count+1)
    assert.equal(updates.length,avatarCount)
    const listing = (await request(admin,200,root)).data
    assert.deepEqual(listing.users.find(u => u.id === user_id).grant,updated.grant)
    const matched = await post(200,{ ...iam,create_new_user:false,expected_binding_user_id:user_id,
      expected_grant_updated_at:updated.grant.updated_at })
    assert.equal(matched.user_id,user_id)
    // Legacy IAM and user edits remain unconditional when all preconditions are absent.
    assert.deepEqual((await post(200,edit)).grant.pages,edit.pages)
    assert.deepEqual((await post(200,iam)).grant.pages,iam.pages)
    await pg.query(`INSERT INTO "user"(id) VALUES ('no-grant')`)
    await post(200,{ ...edit,user_id:'no-grant',expected_grant_updated_at:null })
  })

  await t.test('manual assignment syncs the verified avatar after commit and skips rolled-back assignments',async t => {
    t.after(() => { image=null; avatarError=false })
    subject='avatar-staff'
    image=avatar
    const flow = await begin()
    assert.equal((await request(flow.path,302,flow.tx)).location,'/app/login?iam_error=access_pending')
    const body = { ...allocation,iam_issuer:config.issuer,iam_subject:subject }
    const saved = (await request(admin,200,root,body,same)).data
    assert.equal(created.get(saved.user_id),avatar)
    const id = 'avatar-existing'
    await pg.query('INSERT INTO "user"(id) VALUES ($1)',[id])
    const count = updates.length
    await request(admin,400,root,{ ...body,user_id:id,custom_order_role:'invalid' },same)
    assert.equal(updates.length,count)
    await request(admin,200,root,{ ...body,user_id:id },same)
    assert.deepEqual(updates.slice(count),[{ id,avatar_url:avatar,checkedOut:false }])
    assert.equal(avatars.get(id),avatar)
    avatarError=true
    await request(admin,200,root,{ ...body,user_id:id },same)
    assert.equal(updates.length,count+2)
  })

  await t.test('login repairs null avatars, retries failed sync, and never overwrites with unsafe URLs',async t => {
    t.after(() => { image=null; avatarError=false })
    avatars.delete(adminId)
    image=avatar
    await login('first')
    assert.equal(avatars.get(adminId),avatar)
    image='https://images.test/new-avatar.png'
    avatarError=true
    await login('first')
    assert.equal(avatars.get(adminId),avatar)
    avatarError=false
    const jar = await login('first')
    assert.deepEqual(updates.at(-1),{ id:adminId,avatar_url:image,checkedOut:false })
    assert.equal((await request('/admin/users/me',200,jar)).data.user.avatar_url,image)
    const last = image, count = updates.length
    for (image of unsafeAvatars) {
      const current = await login('first')
      assert.equal((await request(me,200,current)).data.iam_profile.avatar_url,null)
    }
    assert.equal(updates.length,count)
    assert.equal(avatars.get(adminId),last)
  })

  await t.test('application or legacy mode, no cached validation, dependency failures preserve cookies',async () => {
    mode='legacy'
    await request(me,200,root)
    const before = grants
    for (mode of ['offline','timeout','500','403','malformed','schema','issuer','iam','401']) {
      const failed = await request(me,503,root)
      assert.equal(failed.data.code,'IAM_UNAVAILABLE')
      assert(!cookie(failed.res,'d4u_staff_iam_sid'))
    }
    mode=''
    machineError=401
    await request(me,503,root)
    machineError=0
    await request(me,200,root)
    assert.equal(grants-before,2)
  })

  await t.test('machine grant single-flight, cooldown on grant and validation',async () => {
    const client = createClient(config), value = Array.from(users.keys())[0]
    const before = grants
    await Promise.all([client.validate(value),client.validate(value),client.validate(value)])
    assert.equal(grants-before,1)
    mode='429'
    const count = validations
    for (let i=0;i<2;i++) await assert.rejects(client.validate(value),IamUnavailableError)
    assert.equal(validations-count,1)
    mode=''
    const other = createClient(config)
    machineError=429
    for (let i=0;i<2;i++) await assert.rejects(other.validate(value),IamUnavailableError)
    assert.equal(grants-before,2)
    machineError=0
  })

  await t.test('inactive, expired and mismatched identities revoke locally and clear the cookie',async () => {
    for (const failure of ['invalid','expired','clientId','subject','sessionId']) {
      const jar = await login('first')
      mode=failure
      const { res } = await request(me,401,jar)
      assert(cookie(res,'d4u_staff_iam_sid') === 'd4u_staff_iam_sid=')
      mode=''
      const count = validations
      await request(me,401,jar)
      assert.equal(validations,count)
    }
  })

  async function renewableSession() {
    renewable=true
    const jar = await login('first')
    const hash = sha256(jar.split('=')[1])
    const read = async () => (await pg.query<any>('SELECT * FROM d4u_staff_iam_session WHERE session_token_hash=$1',[hash])).rows[0]
    const expire = (seconds = 0) => pg.query(`UPDATE d4u_staff_iam_session
      SET expires_at=now()+$2*interval '1 second' WHERE session_token_hash=$1`,[hash,seconds])
    return { jar,read,expire }
  }

  // Hold the upstream response until the entire HTTP burst has reached Medusa.
  // This exercises real overlap without a timing assumption about localhost.
  function overlap(count: number) {
    const arrived = new Promise<void>(resolve => {
      onArrival = () => { if (--count === 0) setImmediate(resolve) }
    })
    beforeValidate = () => arrived
  }

  await t.test('access-only cookies follow access expiry, renewable cookies respect both ceilings',async t => {
    t.after(() => {
      renewable=false
      localSessionExpiresAt=undefined
      delete process.env.STAFF_IAM_COOKIE_MAX_AGE_SECONDS
    })
    process.env.STAFF_IAM_COOKIE_MAX_AGE_SECONDS='600'
    await login('first')
    renewable=true
    await login('first')
    localSessionExpiresAt=new Date(Date.now()+1200000).toISOString()
    await login('first')
    localSessionExpiresAt=new Date(Date.now()+120000).toISOString()
    await login('first')
  })

  await t.test('15 concurrent admin requests share one validation and update, next request sees revocation',async t => {
    t.after(() => { onArrival=undefined; beforeValidate=undefined; mode='' })
    const jar = await login('first')
    const count = validations
    const updates = () => dbQuery.mock.calls.filter(call => String(call.arguments[0]).includes('SET last_validated_at')).length
    const before = updates()
    overlap(15)
    const results = await Promise.all(Array.from({ length:15 },() => request(me,200,jar)))
    assert(results.every(({res,data}) => !sidHeader(res) && data.auth_provider === 'staff-iam'))
    assert.equal(validations-count,1)
    assert.equal(updates()-before,1)
    mode='invalid'
    const { res } = await request(me,401,jar)
    assert.equal(validations-count,2)
    assert.equal(cookie(res,'d4u_staff_iam_sid'),'d4u_staff_iam_sid=')
  })

  await t.test('CSRF checks are request-local during an authorized flight',async t => {
    t.after(() => { onArrival=undefined; beforeValidate=undefined })
    const count = validations
    overlap(3)
    const [,denied] = await Promise.all([request(me,200,root),request(admin,403,root,{}, {origin}),
      request(admin,401,'d4u_staff_iam_sid='+randomToken(),{}, {origin})])
    assert(!sidHeader(denied.res))
    assert.equal(validations-count,1)
  })

  await t.test('application projection keys are separate and each waiter owns its nested objects',async () => {
    const sid = root.split('=')[1], count = validations
    const [a,b,c] = await Promise.all([true,true,false].map(apps => validateSession(config,sid,apps,true)))
    assert(a && a !== 'forbidden' && b && b !== 'forbidden' && c && c !== 'forbidden')
    assert.equal(validations-count,2)
    assert.equal(c.applications,undefined)
    assert.deepEqual(a,b)
    assert.notEqual(a.context.user_metadata.iam,b.context.user_metadata.iam)
    assert.notEqual(a.profile,b.profile)
    assert.notEqual(a.applications![0],b.applications![0])
  })

  await t.test('five-minute lead rotates once, refreshes every waiting cookie and erases tokens on denial',async t => {
    t.after(() => {
      renewable=false; mode=''; lifetime=3600; localSessionExpiresAt=undefined
      onArrival=undefined; beforeValidate=undefined
    })
    lifetime=7200
    const { jar,read,expire } = await renewableSession()
    const before = await read()
    const start = rotations
    await expire(320)
    assert(!sidHeader((await request(me,200,jar)).res))
    assert.equal(rotations,start)
    await expire(295)
    localSessionExpiresAt=new Date(Date.now()+1800000).toISOString()
    const attempts = validations
    overlap(3)
    const results = await Promise.all([request(me,200,jar),request(me,200,jar),request(me,200,jar)])
    for (const {res} of results) {
      assert(cookie(res,'d4u_staff_iam_sid') === jar)
      checkAge(res,1800,5)
    }
    assert.equal(validations-attempts,1)
    const after = await read()
    assert.equal(rotations-start,1)
    assert.notEqual(before.access_token_enc,after.access_token_enc)
    assert.notEqual(before.refresh_token_enc,after.refresh_token_enc)
    assert(refreshes.has(open(config.key,'refresh:'+after.id,after.refresh_token_enc)))
    await expire()
    mode='refresh-denied'
    const result = await request(me,401,jar)
    assert(cookie(result.res,'d4u_staff_iam_sid') === 'd4u_staff_iam_sid=')
    const denied = await read()
    assert(denied.revoked_at)
    assert.equal(denied.revoked_reason,'refresh')
    assert.equal(denied.refresh_token_enc,null)
    assert.equal(denied.access_token_enc,null)
  })

  await t.test('lead follows the issued token lifetime across rotations, including short grants',async t => {
    t.after(() => { renewable=false; lifetime=3600 })
    const { jar,expire,read } = await renewableSession()
    const start = rotations
    lifetime=60
    await expire(290)
    checkAge((await request(me,200,jar)).res,2592000)
    assert.equal(rotations-start,1)
    assert.equal(Number((await read()).access_token_lifetime_ms),60000)
    await expire(45)
    assert(!sidHeader((await request(me,200,jar)).res))
    assert.equal(rotations-start,1)
    await expire(25)
    await request(me,200,jar)
    assert.equal(rotations-start,2)
  })

  async function unexpectedlyExpired() {
    const session = await renewableSession()
    const row = await session.read()
    assert(+new Date(row.expires_at) > Date.now()+300000)
    users.get(open(config.key,'access:'+row.id,row.access_token_enc)).expiresAt=new Date(0).toISOString()
    return session
  }

  await t.test('unexpected access expiry gets one locked rotation and a fresh online validation',async t => {
    t.after(() => { renewable=false })
    const { jar,read } = await unexpectedlyExpired()
    const before = await read(), start = rotations, count = validations
    const offset = transactionQuery.mock.callCount()
    const { res } = await request(me,200,jar)
    const statements = transactionQuery.mock.calls.slice(offset).map(call => String(call.arguments[0]))
    assert.equal(statements[0],'BEGIN')
    assert.match(statements[1],/FOR UPDATE$/)
    assert.equal(statements.at(-1),'COMMIT')
    assert.equal(validations-count,2)
    assert.equal(rotations-start,1)
    checkAge(res,2592000)
    assert.notEqual((await read()).refresh_token_enc,before.refresh_token_enc)
    assert(!sidHeader((await request(me,200,jar)).res))
    assert.equal(validations-count,3)
  })

  await t.test('fallback rejects invalid grants, inactive tokens and mismatched identities without looping',async t => {
    t.after(() => { renewable=false; mode='' })
    for (const failure of ['refresh-denied','invalid','subject','sessionId','clientId']) {
      const { jar,read } = await unexpectedlyExpired()
      const start = rotations, count = validations
      mode=failure
      const { res } = await request(me,401,jar)
      mode=''
      assert.equal(cookie(res,'d4u_staff_iam_sid'),'d4u_staff_iam_sid=')
      assert.equal(validations-count,failure === 'refresh-denied' ? 1 : 2)
      assert.equal(rotations-start,1)
      const row = await read()
      assert(row.revoked_at)
      assert.equal(row.refresh_token_enc,null)
      assert.equal(row.access_token_enc,null)
    }
  })

  await t.test('fallback rolls back on dependency failure and releases rejected flights for retry',async t => {
    t.after(() => { renewable=false; refreshError=0 })
    const { jar,read } = await unexpectedlyExpired()
    const before = await read()
    for (refreshError of [500,429,'offline'] as const) {
      const count = validations, start = rotations
      const { res,data } = await request(me,503,jar)
      assert.equal(transactionQuery.mock.calls.at(-1)?.arguments[0],'ROLLBACK')
      assert.equal(data.code,'IAM_UNAVAILABLE')
      assert(!sidHeader(res))
      assert.equal(validations-count,1)
      assert.equal(rotations-start,1)
      assert.deepEqual(await read(),before)
    }
    refreshError=0
    checkAge((await request(me,200,jar)).res,2592000)
  })

  await t.test('refresh dependency failures preserve the cookie and both ciphertexts for retry',async t => {
    t.after(() => { renewable=false; refreshError=0 })
    const { jar,read,expire } = await renewableSession()
    await expire(15)
    const before = await read()
    assert(before.access_token_enc && before.refresh_token_enc)
    const count = validations
    for (refreshError of [500,502,503,429,401,403,'offline','malformed','timeout'] as const) {
      const attempts = rotations
      const { res,data } = await request(me,503,jar)
      assert.equal(data.code,'IAM_UNAVAILABLE')
      assert.equal(cookie(res,'d4u_staff_iam_sid'),'')
      assert.equal(rotations,attempts+1)
      assert.equal(validations,count)
      const current = await read()
      assert.equal(current.revoked_at,null)
      assert.equal(current.revoked_reason,null)
      assert.equal(current.access_token_enc,before.access_token_enc)
      assert.equal(current.refresh_token_enc,before.refresh_token_enc)
    }
    refreshError=0
    await request(me,200,jar)
    assert.notEqual((await read()).refresh_token_enc,before.refresh_token_enc)
  })

  for (const token of ['access','refresh']) {
    await t.test('key rotation invalidates unreadable '+token+' tokens and clears the cookie',async t => {
      t.after(() => {
        process.env.STAFF_IAM_TOKEN_ENCRYPTION_KEY=env.STAFF_IAM_TOKEN_ENCRYPTION_KEY
        renewable=false
      })
      const { jar,read,expire } = await renewableSession()
      if (token === 'refresh') await expire()
      process.env.STAFF_IAM_TOKEN_ENCRYPTION_KEY=randomToken()
      const attempts = rotations, count = validations
      const { res } = await request(me,401,jar)
      assert.equal(cookie(res,'d4u_staff_iam_sid'),'d4u_staff_iam_sid=')
      assert.equal(rotations,attempts)
      assert.equal(validations,count)
      const row = await read()
      assert(row.revoked_at)
      assert.equal(row.revoked_reason,'invalid')
      assert.equal(row.access_token_enc,null)
      assert.equal(row.refresh_token_enc,null)
    })
  }

  const sign = (raw:string,time=String(Math.floor(Date.now()/1000))) => ({
    'x-iam-revocation-time':time,
    'x-iam-revocation-signature':createHmac('sha256',Buffer.from(env.STAFF_IAM_REVOKE_SECRET,'base64url'))
      .update(['365d4u/iam/session-revocation/v1','POST',revokePath,base,time,raw].join('\n')).digest('hex'),
  })
  await t.test('revocation notifier protocol, idempotent durable tombstones, logout and session isolation',async () => {
    const jar = await login('first')
    const sessionId = Array.from(users.values()).at(-1).sessionId
    const payload = JSON.stringify({ issuer:config.issuer,sessionId },null,2)
    delete process.env.STAFF_IAM_REVOKE_SECRET
    await request(revokePath,404,'',payload,sign(payload))
    process.env.STAFF_IAM_REVOKE_SECRET=env.STAFF_IAM_REVOKE_SECRET
    await request(revokePath,401,'',payload,sign(payload+' '))
    await request(revokePath,401,'',payload,sign(payload,'1'))
    const wrong = JSON.stringify({ issuer:origin,sessionId })
    await request(revokePath,400,'',wrong,sign(wrong))
    await request(me,200,jar)
    for (let i=0;i<2;i++) await request(revokePath,204,'',payload,sign(payload))
    const count = validations
    await request(me,401,jar)
    assert.equal(validations,count)
    const local = await login('first')
    const legacy = cookie((await request('/fixture/feishu',200)).res,'connect.sid')
    await request(me,401,legacy)
    await request(me,200,legacy+'; '+local)
    await request(me,401,legacy)
    await request('/fixture/check/session',200,legacy)
    await request(prefix+'/logout',403,local,{}, {origin})
    const result = await request(prefix+'/logout',200,legacy+'; '+local,{},same)
    assert(result.data.ok)
    assert.equal(new URL(result.data.end_session_url).searchParams.get('post_logout_redirect_uri'),env.STAFF_IAM_LOGOUT_REDIRECT_URI)
    for (const name of ['connect.sid','d4u_staff_iam_sid']) assert(cookie(result.res,name)===name+'=')
    assert(!sidHeader(result.res).includes('Max-Age='))
    assert(sidHeader(result.res).includes('Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax'))
    await request('/fixture/check/session',401,legacy)
    await request(me,401,local)
    assert.equal((await pg.query('SELECT * FROM d4u_staff_iam_revoked_session')).rows.length,2)
  })

  await t.test('native DELETE /auth/session revokes IAM sessions on same-origin, blocks cross-origin, fails closed on DB error, and ignores non-IAM sessions',async t => {
    const deleteSession = async (status: number, jar = '', headers: Record<string,string> = {}) => {
      const res = await fetch(base+'/auth/session',{ method:'DELETE',redirect:'manual',
        headers:{ ...(jar ? { cookie:jar } : {}),...headers } })
      const text = await res.text()
      assert.equal(res.status,status,'DELETE /auth/session status')
      for (const secret of sensitive) assert(![text,...res.headers.values()].join(' ').includes(secret),'private data in response')
      return { res,data:text.startsWith('{') ? JSON.parse(text) : null }
    }

    // 1. Non-IAM session (no d4u_staff_iam_sid cookie) passes straight through to native Medusa DELETE /auth/session
    const plain = cookie((await request('/fixture/emailpass',200)).res,'connect.sid')
    await request('/fixture/check/session',200,plain)
    const plainDel = await deleteSession(200,plain)
    assert.equal(plainDel.data?.success,true)
    assert.equal(cookie(plainDel.res,'connect.sid'),'connect.sid=')
    assert.equal(cookie(plainDel.res,'d4u_staff_iam_sid'),'')
    await request('/fixture/check/session',401,plain)

    // 2. Cross-origin or missing-origin DELETE /auth/session with d4u_staff_iam_sid is blocked with 403 without revoking
    const iamJar = await login('first')
    const iamHash = sha256(iamJar.split('=')[1])
    const beforeRow = (await pg.query<any>('SELECT issuer,iam_session_id,revoked_at FROM d4u_staff_iam_session WHERE session_token_hash=$1',[iamHash])).rows[0]
    assert.equal(beforeRow.revoked_at,null)
    const tombstonesBefore = (await pg.query('SELECT * FROM d4u_staff_iam_revoked_session')).rows.length
    for (const badHeaders of [{ origin }, { origin:'https://evil.invalid' }, {}] as Record<string,string>[]) {
      const denied = await deleteSession(403,iamJar,badHeaders)
      assert.equal(denied.res.headers.get('cache-control'),'private, no-store')
      assert.equal(denied.res.headers.get('referrer-policy'),'no-referrer')
      assert.equal(sidHeader(denied.res),'')
    }
    assert.equal((await pg.query('SELECT * FROM d4u_staff_iam_revoked_session')).rows.length,tombstonesBefore)
    await request(me,200,iamJar)

    // 3. DB failure fails closed with 503 and preserves the cookie & session
    let failNext = true
    const originalQuery = database(env.DATABASE_URL).query
    t.mock.method(database(env.DATABASE_URL),'query',(...args: any[]) => {
      if (failNext && String(args[0]).includes('FROM d4u_staff_iam_session')) {
        failNext = false
        return Promise.reject(new Error('db unavailable'))
      }
      return (originalQuery as any).apply(database(env.DATABASE_URL),args)
    })
    const errRes = await deleteSession(503,iamJar,same)
    assert.equal(errRes.data?.code,'IAM_UNAVAILABLE')
    assert.equal(sidHeader(errRes.res),'')
    await request(me,200,iamJar)

    // 4. Pure cookie-only IAM session (no connect.sid) logs out cleanly via same-origin DELETE /auth/session
    const pureIam = await login('first')
    const pureHash = sha256(pureIam.split('=')[1])
    const pureBefore = (await pg.query<any>('SELECT issuer,iam_session_id FROM d4u_staff_iam_session WHERE session_token_hash=$1',[pureHash])).rows[0]
    const pureRes = await deleteSession(200,pureIam+'; d4u_staff_iam_tx=stale',same)
    assert.equal(pureRes.data?.success,true)
    assert.equal(pureRes.res.headers.get('cache-control'),'private, no-store')
    assert.equal(pureRes.res.headers.get('referrer-policy'),'no-referrer')
    for (const name of ['d4u_staff_iam_sid','d4u_staff_iam_tx'])
      assert.equal(cookie(pureRes.res,name),name+'=')
    assert(!sidHeader(pureRes.res).includes('Max-Age='))
    assert(sidHeader(pureRes.res).includes('Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax'))
    const pureAfter = (await pg.query<any>('SELECT revoked_at,revoked_reason,access_token_enc,refresh_token_enc FROM d4u_staff_iam_session WHERE session_token_hash=$1',[pureHash])).rows[0]
    assert(pureAfter.revoked_at)
    assert.equal(pureAfter.revoked_reason,'logout')
    assert.equal(pureAfter.access_token_enc,null)
    assert.equal(pureAfter.refresh_token_enc,null)
    const pureTombstones = await pg.query<any>('SELECT source FROM d4u_staff_iam_revoked_session WHERE issuer=$1 AND iam_session_id=$2',[pureBefore.issuer,pureBefore.iam_session_id])
    assert.equal(pureTombstones.rows.length,1)
    assert.equal(pureTombstones.rows[0].source,'logout')
    const countBeforePure = validations
    await request(me,401,pureIam)
    assert.equal(validations,countBeforePure)

    // 5. Dual session (d4u_staff_iam_sid + connect.sid) revokes IAM session AND hands off to native DELETE /auth/session
    const legacy = cookie((await request('/fixture/feishu',200)).res,'connect.sid')
    await request('/fixture/check/session',200,legacy)
    const okRes = await deleteSession(200,legacy+'; '+iamJar+'; d4u_staff_iam_tx=stale',same)
    assert.equal(okRes.data?.success,true)
    assert.equal(okRes.res.headers.get('cache-control'),'private, no-store')
    assert.equal(okRes.res.headers.get('referrer-policy'),'no-referrer')
    for (const name of ['connect.sid','d4u_staff_iam_sid','d4u_staff_iam_tx'])
      assert.equal(cookie(okRes.res,name),name+'=')
    assert(!sidHeader(okRes.res).includes('Max-Age='))
    assert(sidHeader(okRes.res).includes('Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax'))
    const afterRow = (await pg.query<any>('SELECT revoked_at,revoked_reason,access_token_enc,refresh_token_enc FROM d4u_staff_iam_session WHERE session_token_hash=$1',[iamHash])).rows[0]
    assert(afterRow.revoked_at)
    assert.equal(afterRow.revoked_reason,'logout')
    assert.equal(afterRow.access_token_enc,null)
    assert.equal(afterRow.refresh_token_enc,null)
    const tombstones = await pg.query<any>('SELECT source FROM d4u_staff_iam_revoked_session WHERE issuer=$1 AND iam_session_id=$2',[beforeRow.issuer,beforeRow.iam_session_id])
    assert.equal(tombstones.rows.length,1)
    assert.equal(tombstones.rows[0].source,'logout')
    await request('/fixture/check/session',401,legacy)
    const countBefore = validations
    await request(me,401,iamJar)
    assert.equal(validations,countBefore)

    const customer = cookie((await request('/fixture/customer',200)).res,'connect.sid')
    const identity = (await request('/fixture/check/customer',200,customer)).data
    const dual = await deleteSession(200,customer+'; '+await login('first'),same)
    assert.equal(cookie(dual.res,'connect.sid'),'')
    assert.equal(cookie(dual.res,'d4u_staff_iam_sid'),'d4u_staff_iam_sid=')
    assert.deepEqual((await request('/fixture/check/customer',200,customer)).data,identity)
  })

  await t.test('a tombstone recorded during the IAM round trip blocks the final update',async t => {
    t.after(() => { beforeValidate=undefined })
    const jar = await login('first')
    const sessionId = Array.from(users.values()).at(-1).sessionId
    beforeValidate = async () => {
      await pg.query(`INSERT INTO d4u_staff_iam_revoked_session(issuer,iam_session_id,source)
        VALUES ($1,$2,'push')`,[config.issuer,sessionId])
    }
    const { res } = await request(me,401,jar)
    assert.equal(cookie(res,'d4u_staff_iam_sid'),'d4u_staff_iam_sid=')
  })

  await t.test('standalone console IAM with the shared Medusa callback',async t => {
    t.after(() => {
      renewable=false
      localSessionExpiresAt=undefined
      delete process.env.STAFF_CONSOLE_ORIGIN
      delete process.env.STAFF_CONSOLE_BFF_SECRET
      delete process.env.STAFF_CONSOLE_LOGOUT_REDIRECT_URI
    })
    const consoleOrigin = 'http://localhost:3002', secret = randomToken()
    const start = prefix+'/start?client=console', exchange = prefix+'/console/exchange'
    const key = 'x-d4u-console-bff-secret', bff = { [key]:secret }, write = { ...bff,origin:consoleOrigin }
    const invalid = { code:'INVALID_HANDOFF',message:'Invalid or expired handoff code' }
    const returnTo = '/orders?page=3#paid'
    sensitive.push(secret)
    assert.deepEqual((await request(start,400)).data,{ code:'CONSOLE_IAM_DISABLED',message:'Console IAM is not configured' })
    await request(exchange,401,'',{},bff)
    process.env.STAFF_CONSOLE_ORIGIN=consoleOrigin
    process.env.STAFF_CONSOLE_BFF_SECRET=secret
    assert.equal((await request(prefix+'/config',200)).data.console_iam_enabled,true)

    async function consoleStart(target=returnTo,console_tx=randomToken()) {
      sensitive.push(console_tx)
      const flow = await begin(new URLSearchParams({ client:'console',console_tx,returnTo:target }).toString())
      assert(!flow.params.has('console_tx'))
      const { rows:[state] } = await pg.query<any>('SELECT * FROM d4u_staff_iam_login_state WHERE state_hash=$1',
        [sha256(flow.state)])
      assert.equal(state.target,'console')
      assert.equal(state.console_tx_hash,sha256(console_tx))
      assert.equal(state.return_to,safeConsoleReturn(target))
      return { ...flow,console_tx }
    }

    async function handoff(target=returnTo,baseUrl=consoleOrigin) {
      subject='first'
      const { path,tx,console_tx } = await consoleStart(target)
      const { res,location } = await request(path,302,tx+'; '+root)
      assert.equal(sidHeader(res),'')
      assert.equal(cookie(res,'connect.sid'),'')
      assert.equal(cookie(res,'d4u_staff_iam_tx'),'d4u_staff_iam_tx=')
      const code = new URL(location!).searchParams.get('code')!
      assert.match(code,/^[\w-]{43}$/)
      assert.equal(location,baseUrl+'/api/auth/iam/callback?code='+code)
      sensitive.push(code)
      const codeHash = sha256(code)
      const { rows:[row] } = await pg.query<any>('SELECT * FROM d4u_staff_iam_console_handoff WHERE code_hash=$1',[codeHash])
      assert.equal(row.console_tx_hash,sha256(console_tx))
      assert.equal(row.return_to,safeConsoleReturn(target))
      assert.equal(row.consumed_at,null)
      assert.equal(+new Date(row.expires_at)-Number(new Date(row.created_at)),30000)
      const sid = open(config.key,'console-handoff:'+codeHash,row.sid_enc)
      assert.match(sid,/^[\w-]{43}$/)
      assert.notEqual('d4u_staff_iam_sid='+sid,root)
      assert.throws(() => open(config.key,'console-handoff:'+sha256(randomToken()),row.sid_enc))
      return { body:{ code,console_tx },sid,codeHash }
    }

    await t.test('client, transaction bounds, error routing, pending grant and state replay',async () => {
      for (const client of ['','unknown','console&client=medusa_admin']) await request(prefix+'/start?client='+client,400)
      for (const suffix of ['','&console_tx=','&console_tx='+'a'.repeat(31),'&console_tx='+'z'.repeat(129),
        '&console_tx='+randomToken()+'%2B','&console_tx='+randomToken()+'&console_tx='+randomToken()]) {
        assert.deepEqual((await request(start+suffix,400)).data,{ code:'INVALID_CONSOLE_TX',message:'Invalid console_tx' })
      }
      for (const [length,error] of [[32,'access_denied'],[128,'invalid_state']] as const) {
        const flow = await consoleStart('//elsewhere','a'.repeat(length))
        const path = prefix+'/callback?state='+flow.state+(length===32 ? '&error=denied' : '')
        assert.equal((await request(path,302,flow.tx)).location,consoleOrigin+'/login?iam_error='+error)
        assert.equal((await request(flow.path,302,flow.tx)).location,consoleOrigin+'/login?iam_error=invalid_state')
      }
      subject='pending-console'
      const flow = await consoleStart()
      assert.equal((await request(flow.path+'&client=console',302,'')).location,consoleOrigin+'/login?iam_error=invalid_state')
      const pending = await request(flow.path,302,flow.tx)
      assert.equal(pending.location,consoleOrigin+'/login?iam_error=access_pending')
      assert(!sidHeader(pending.res))
      assert.equal((await pg.query('SELECT * FROM d4u_staff_iam_console_handoff')).rows.length,0)
      subject='first'
      const native = await begin('client=medusa_admin&returnTo=/app/orders')
      const nativeResult = await request(native.path+'&client=console',302,native.tx)
      assert.equal(nativeResult.location,'/app/orders')
      checkAge(nativeResult.res,lifetime,5)
    })

    await t.test('legacy requests without a safe destination fall back to console login without a handoff',async () => {
      subject='first'
      const flow = await begin('returnTo=//elsewhere.invalid')
      const result = await request(flow.path,302,flow.tx)
      assert.equal(result.location,consoleOrigin+'/login')
      checkAge(result.res,lifetime,5)
      assert.equal((await pg.query('SELECT * FROM d4u_staff_iam_console_handoff')).rows.length,0)
    })

    await t.test('only one exchange wins and failed credentials do not burn a valid code',async () => {
      const { body,sid,codeHash } = await handoff()
      await request(exchange,401,'',body)
      for (const value of ['short',randomToken()]) await request(exchange,401,'',body,{ [key]:value })
      for (const attempt of [{},{ ...body,code:42 },{ ...body,console_tx:'' },{ ...body,console_tx:randomToken() },
        { ...body,code:randomToken() }]) assert.deepEqual((await request(exchange,401,'',attempt,bff)).data,invalid)
      const results = await Promise.all([1,2].map(() => request(exchange,[200,401],'',body,bff)))
      assert.deepEqual(results.map(r => r.res.status).sort(),[200,401])
      const success = results.find(r => r.res.status===200)!
      assert(!sidHeader(success.res))
      assert.deepEqual(results.find(r => r.res.status===401)!.data,invalid)
      const max_age_ms = success.data.max_age_ms
      assert.equal(typeof max_age_ms,'number')
      assert(max_age_ms<=lifetime*1000 && max_age_ms>=(lifetime-5)*1000)
      assert.deepEqual(success.data,{ sid,return_to:returnTo,max_age_ms })
      sensitive.push(sid)
      assert.deepEqual((await request(exchange,401,'',body,bff)).data,invalid)
      assert((await pg.query<any>('SELECT consumed_at FROM d4u_staff_iam_console_handoff WHERE code_hash=$1',
        [codeHash])).rows[0].consumed_at)
      const jar = 'd4u_staff_iam_sid='+sid
      const payload = JSON.stringify({ issuer:config.issuer,sessionId:Array.from(users.values()).at(-1).sessionId })
      await request(me,200,jar,undefined,bff)
      await request(revokePath,204,'',payload,sign(payload))
      const count = validations
      await request(me,401,jar,undefined,bff)
      assert.equal(validations,count)
      await request(me,200,root)
    })

    await t.test('expired handoffs are denied and pruned, return paths rechecked at redemption',async () => {
      const expired = await handoff('/api/logout')
      await pg.query('UPDATE d4u_staff_iam_console_handoff SET expires_at=now() WHERE code_hash=$1',[expired.codeHash])
      assert.deepEqual((await request(exchange,401,'',expired.body,bff)).data,invalid)
      const next = await handoff()
      assert.equal((await pg.query('SELECT 1 FROM d4u_staff_iam_console_handoff WHERE code_hash=$1',
        [expired.codeHash])).rows.length,0)
      await pg.query("UPDATE d4u_staff_iam_console_handoff SET return_to='//external.test' WHERE code_hash=$1",[next.codeHash])
      assert.equal((await request(exchange,200,'',next.body,bff)).data.return_to,'/')
    })

    await t.test('same-origin console redirects include the base path while BFF requests use the bare origin',async t => {
      const host = 'https://testmedusa.365d4u.com', baseUrl = host+'/test-admin'
      t.after(() => {
        process.env.IAM_REDIRECT_URI=env.IAM_REDIRECT_URI
        process.env.STAFF_CONSOLE_ORIGIN=consoleOrigin
        delete process.env.STAFF_CONSOLE_BASE_PATH
        subject='first'
      })
      process.env.IAM_REDIRECT_URI=host+'/auth/staff/iam/callback'
      process.env.STAFF_CONSOLE_ORIGIN=host
      process.env.STAFF_CONSOLE_BASE_PATH='/test-admin'
      assert.equal(iamConfig().consoleLogoutRedirect,baseUrl+'/login')
      assert.equal((await request(prefix+'/config',200)).data.console_iam_enabled,true)
      await t.test('invalid state uses the configured console login including its base path',async () => {
        const invalid = await request(prefix+'/callback?client=medusa_admin&returnTo=//elsewhere.invalid',302)
        assert.equal(invalid.location,baseUrl+'/login?iam_error=invalid_state')
        assert.equal(sidHeader(invalid.res),'')
        assert.equal(cookie(invalid.res,'d4u_staff_iam_tx'),'d4u_staff_iam_tx=')
      })
      const denied = await consoleStart()
      const error = await request(prefix+'/callback?state='+denied.state+'&error=access_denied',302,denied.tx)
      assert.equal(error.location,baseUrl+'/login?iam_error=access_denied')
      subject='pending-console'
      const pending = await consoleStart()
      assert.equal((await request(pending.path,302,pending.tx)).location,baseUrl+'/login?iam_error=access_pending')

      const { body,sid } = await handoff(returnTo,baseUrl)
      const headers = { ...bff,origin:host }
      assert.equal((await request(exchange,200,'',body,headers)).data.sid,sid)
      sensitive.push(sid)
      const jar = 'd4u_staff_iam_sid='+sid
      await request(prefix+'/logout',403,jar,{}, { ...bff,origin:baseUrl })
      const logout = await request(prefix+'/logout',200,jar,{},headers)
      assert.equal(new URL(logout.data.end_session_url).searchParams.get('post_logout_redirect_uri'),baseUrl+'/login')
      assert.equal(sidHeader(logout.res),'')
    })

    await t.test('BFF writes, IAM refresh and logout leave customer and native sessions intact',async () => {
      renewable=true
      const { body,sid } = await handoff()
      assert.deepEqual((await request(exchange,200,'',body,bff)).data,
        { sid,return_to:returnTo,max_age_ms:config.cookieMaxAgeMs })
      const customer = cookie((await request('/fixture/customer',200)).res,'connect.sid')
      const identity = (await request('/fixture/check/customer',200,customer)).data
      assert.equal(identity.actor_type,'customer')
      const jar = customer+'; d4u_staff_iam_sid='+sid
      const grant = { user_id:adminId,enabled:true,super_admin:true,pages:[] }
      const count = validations
      for (const headers of [{ origin:consoleOrigin },{ origin:consoleOrigin,authorization:'Bearer unrelated' },
        { ...write,[key]:randomToken() },bff,{ ...bff,origin }] as Record<string,string>[])
        await request(admin,403,jar,grant,headers)
      assert.equal(validations,count)
      const saved = await request(admin,200,jar,grant,{ ...write,authorization:'Bearer unrelated' })
      assert.equal(saved.data.user_id,adminId)
      assert.equal(saved.res.headers.get('x-d4u-staff-iam-max-age-ms'),null)
      assert.equal(validations,count+1)
      assert.equal((await request(me,200,jar,undefined,{ ...bff,authorization:'Basic sk_fixture' })).data.auth_provider,'staff-iam')
      assert.deepEqual((await request('/fixture/check/customer',200,customer)).data,identity)
      const hash = sha256(sid)
      await pg.query('UPDATE d4u_staff_iam_session SET expires_at=now() WHERE session_token_hash=$1',[hash])
      localSessionExpiresAt=new Date(Date.now()+1200000).toISOString()
      const before = rotations
      const renewed = await request(me,200,jar,undefined,bff)
      assert.equal(rotations,before+1)
      assert.equal(cookie(renewed.res,'d4u_staff_iam_sid'),'d4u_staff_iam_sid='+sid)
      checkAge(renewed.res,1200,5)
      const age = Number(renewed.res.headers.get('X-D4U-Staff-Iam-Max-Age-Ms'))
      assert(age>=1195000 && age<=1200000 && sidHeader(renewed.res).includes('Max-Age='+Math.floor(age/1000)+';'))
      sensitive.push(sid)
      await request(prefix+'/logout',403,jar,{}, { origin:consoleOrigin })
      await request(prefix+'/logout',403,jar,{},bff)
      await request(me,200,jar,undefined,bff)
      const loggedOut = await request(prefix+'/logout',200,jar,{},write)
      assert(loggedOut.data.ok)
      assert.equal(cookie(loggedOut.res,'connect.sid'),'')
      const url = new URL(loggedOut.data.end_session_url)
      assert.equal(url.searchParams.get('client_id'),config.clientId)
      assert.equal(url.searchParams.get('post_logout_redirect_uri'),consoleOrigin+'/login')
      const { rows:[revoked] } = await pg.query<any>('SELECT * FROM d4u_staff_iam_session WHERE session_token_hash=$1',[hash])
      assert.equal(revoked.revoked_reason,'logout')
      assert.equal(revoked.access_token_enc,null)
      assert.equal(revoked.refresh_token_enc,null)
      await request(me,401,jar,undefined,bff)
      await request(me,200,root)
      process.env.STAFF_CONSOLE_LOGOUT_REDIRECT_URI=consoleOrigin+'/signed-out'
      const custom = await request(prefix+'/logout',200,'',{},write)
      assert.equal(new URL(custom.data.end_session_url).searchParams.get('post_logout_redirect_uri'),consoleOrigin+'/signed-out')
      const native = await request(prefix+'/logout',200,customer+'; '+await login('first'),{},same)
      assert.equal(new URL(native.data.end_session_url).searchParams.get('post_logout_redirect_uri'),env.STAFF_IAM_LOGOUT_REDIRECT_URI)
      assert.equal(cookie(native.res,'connect.sid'),'')
      assert.deepEqual((await request('/fixture/check/customer',200,customer)).data,identity)
    })
  })

  await t.test('Feishu closure and emergency password switch',async () => {
    const flags = (await request(prefix+'/config',200)).data
    assert.deepEqual(flags,{ enabled:true,console_iam_enabled:false,password_login_enabled:false,legacy_feishu_enabled:false,
      start_path:prefix+'/start',logout_path:prefix+'/logout' })
    assert.equal((await request('/api/staff/feishu/config',200)).data.enabled,false)
    for (const path of ['/api/staff/feishu/start','/api/staff/feishu/callback','/auth/user/feishu'])
      await request(path,403)
    const password = '/auth/user/emailpass'
    assert.equal((await request(password,403,'',{})).data.code,'PASSWORD_LOGIN_DISABLED')
    const emergency = cookie((await request('/fixture/emailpass',200)).res,'connect.sid')
    await request(me,401,emergency)
    process.env.STAFF_PASSWORD_LOGIN_ENABLED='true'
    await request(password,401,'',{})
    await request(me,200,emergency)
    process.env.STAFF_IAM_ENABLED='false'
    delete process.env.STAFF_PASSWORD_LOGIN_ENABLED
    assert.equal(passwordEnabled(),true)
    await request(prefix+'/start',404)
    Object.assign(process.env,env)
  })

  await t.test('encrypted persistence, redacted logs and migration rollback preserve data',async () => {
    const read = async () => JSON.stringify(await Promise.all(['login_state','binding','session','revoked_session','console_handoff']
      .map(async name => (await pg.query('SELECT * FROM d4u_staff_iam_'+name+' ORDER BY 1')).rows)))
    const before = await read()
    for (const value of [...sensitive,root.split('=')[1]]) {
      assert(!before.includes(value),'secret in database')
      assert(!logs.join('\n').includes(value),'secret in logs')
    }
    await migrate('down')
    await migrate('up')
    assert(before === await read())
    await request(me,200,root)
  })
})
