import { exerciseStories } from './stories-route-fixture'
import StoriesService from '../src/modules/stories/service'
import { Migration20261225071200 as StoriesMigration } from '../src/modules/stories/migrations/Migration20261225071200'
import { Migration20261223054600 as AuditMigration } from '../src/modules/staff-iam/migrations/Migration20261223054600'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import type { StaffAuditLog } from '../src/shared/contracts'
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
import { Migration20261220180000 as DirectoryMigration } from '../src/modules/staff-iam/migrations/Migration20261220180000'
import { runtimeIssues } from '../src/lib/runtime-preflight'
import { redactWooUrl, registerWooLogRedaction } from '../src/lib/woocommerce-logging'
import { database, sha256 } from '../src/modules/payment-shared/security'
import { hashScryptPassword } from '../src/lib/auth/scrypt-password'
import { issueWooMobilePassword, requireWooMobileStaff } from '../src/compat/woo-mobile/auth'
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
  STAFF_IAM_UPSTREAM_APP_ID: 'fixture-app', STAFF_IAM_REVOKE_SECRET: randomToken(),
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
  assert.throws(() => iamConfig({ ...env,STAFF_IAM_UPSTREAM_APP_ID:'' }))
  assert.deepEqual(iamIssues({...env,FEISHU_ENABLED:'false',STAFF_LEGACY_SSO_SECRET:'ignored'},true),[])
  const { key } = iamConfig({ ...env,STAFF_IAM_TOKEN_ENCRYPTION_KEY:'' })
  const value = randomToken(), encrypted = seal(key,'access:1',value)
  assert.notEqual(encrypted,seal(key,'access:1',value))
  assert.equal(open(key,'access:1',encrypted),value)
  for (const aad of ['access:2','refresh:1']) assert.throws(() => open(key,aad,encrypted))
  assert.equal(redactWooUrl('/admin/staff-access/employees/detail?from=secret'),
    '/admin/staff-access/employees/detail')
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

const staffTables = `CREATE TABLE "user"(id text PRIMARY KEY,email text,first_name text,last_name text,avatar_url text,metadata jsonb,
  created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),deleted_at timestamptz);
  CREATE TABLE auth_identity(id text PRIMARY KEY,app_metadata jsonb,deleted_at timestamptz);
  CREATE TABLE provider_identity(id text PRIMARY KEY,entity_id text NOT NULL,provider text NOT NULL,auth_identity_id text NOT NULL,provider_metadata jsonb,deleted_at timestamptz);
  CREATE TABLE auth_mfa_factor(id text PRIMARY KEY,auth_identity_id text NOT NULL,provider text NOT NULL,status text NOT NULL,deleted_at timestamptz);
  CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
  CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
  CREATE FUNCTION d4u_invoice_actor_name(text) RETURNS text LANGUAGE sql AS 'SELECT $1';`

test('365D IAM with the real Medusa file router, isolated user module and PGlite',async t => {
  const original = { ...process.env }
  t.after(() => { process.env = original })
  const { pg, rt } = await fixture()
  t.after(() => pg.close())
  const records: StaffAuditLog[] = []
  t.mock.method(auditQueue,'add',(row:StaffAuditLog) => records.push(row))
  await pg.exec(staffTables)
  await nativeReadFixture(pg)
  async function migrate(direction: 'up'|'down') {
    const migrations = [new Migration(null!,null!),new LifetimeMigration(null!,null!),new ConsoleMigration(null!,null!),new DirectoryMigration(null!,null!),new AuditMigration(null!,null!),new StoriesMigration(null!,null!)]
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
  const machines = new Set<string>()
  const sensitive = [env.IAM_CLIENT_SECRET,env.STAFF_IAM_TOKEN_ENCRYPTION_KEY,env.STAFF_IAM_REVOKE_SECRET]
  let subject = 'first', mode = '', discovery = '', machineError = 0, renewable = false
  let lifetime = 3600, localSessionExpiresAt: string | undefined
  let image: string | null = null, avatarError = false
  let beforeValidate: (() => Promise<void>) | undefined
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
      return res.sendStatus(400)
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
    stories:new StoriesService(),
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
      const { rows } = await pg.query<{ id: string; avatar_url: string | null }>('SELECT id,avatar_url FROM "user" WHERE id=$1',[id])
      return [{ id,avatar_url:rows[0]?.avatar_url ?? null }]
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
  async function request(path: string, status: number | number[], jar = '', body?: any, headers: Record<string,string> = {}, method?:string) {
    const res = await fetch(base+path,{ redirect:'manual',headers:{ cookie:jar,'content-type':'application/json',...(path.includes('/iam/cli/') && {'x-d4u-cli-version':'0.13.0'}),...headers },
      method: method ?? (body !== undefined ? 'POST':'GET'),body:typeof body === 'string' ? body : JSON.stringify(body) })
    const text = await res.text()
    if (Array.isArray(status)) assert(status.includes(res.status),path.split('?')[0]+' status '+res.status)
    else assert.equal(res.status,status,path.split('?')[0]+' status')
    if (path.startsWith(prefix) || path === revokePath) {
      assert.equal(res.headers.get('cache-control'),'private, no-store')
      assert.equal(res.headers.get('referrer-policy'),'no-referrer')
    }
    for (const secret of sensitive) assert(![text,...res.headers.values()].join(' ').includes(secret),'private data in response')
    return { res,text,location:res.headers.get('location'),data:text.startsWith('{') ? JSON.parse(text) : null }
  }
  async function begin(paramsQuery = 'returnTo=/app/products', txCookie = 'd4u_staff_iam_tx') {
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
    return { path:prefix+'/callback?state='+state+'&code='+code,tx:cookie(res,txCookie),params,code,state }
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
    if (!renewable) checkAge(res,Math.min(lifetime,iamConfig().cookieMaxAgeMs/1000),5)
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
  await pg.exec(`INSERT INTO d4u_staff_directory_state(upstream_provider,upstream_app_id,directory_fresh,last_trusted_at)
    VALUES ('feishu','fixture-app',true,now());
    INSERT INTO d4u_staff_directory_employee(upstream_provider,upstream_app_id,open_id,name,listed)
    VALUES ('feishu','fixture-app','open-first','First',true), ('feishu','fixture-app','open-second','Second',true);
    INSERT INTO d4u_staff_direct_grant(upstream_provider,upstream_app_id,open_id,is_super_admin)
    VALUES ('feishu','fixture-app','open-first',true)`)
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
    const projected = appRequests
    const listing = (await request(admin,200,root)).data
    adminId = listing.self
    assert.equal(listing.employees[0].userId,adminId)
    const { rows:[userRow] } = await pg.query<any>('SELECT email,avatar_url FROM "user" WHERE id=$1',[adminId])
    assert.match(userRow.email,/^iam-.*@staff.invalid$/)
    assert.equal(userRow.avatar_url,avatar)
    assert.deepEqual((await request('/admin/users/me',200,root)).data.user,{ id:adminId,avatar_url:avatar })
    assert.equal((await request('/admin/orders',200,root)).data.count,0)
    await request('/admin/order-center/orders',200,root)
    await request('/admin/order-progress-links',401)
    await request('/admin/order-progress-links/customers/search',400,root)
    await request('/admin/order-progress-links?limit=0',400,root)
    await request('/admin/order-progress-links',400,root,{items:[]},{origin:base})
    assert.equal(validations-start,0)
    const apps = (await request(me+'?include_applications=true',200,root)).data.applications
    assert.equal(apps[0].id,'fixture')
    assert.equal(appRequests,projected)
    assert.equal(grants,1)
    assert(!cookie((await request(me,200,root)).res,'connect.sid'))
    await request(me,401)
  })

  await t.test('CLI and browser sessions remain isolated through Medusa routing and shared IAM callback',async t => {
    const cli = prefix+'/cli', whoami = '/admin/catalog-cli/whoami'
    for (const path of [cli+'/start',cli+'/poll']) {
      const before = records.length
      await request(path,426,'',{}, {'x-d4u-cli-version':'0.6.0'})
      assert.equal(records.length,before+1)
      assert.equal(records.at(-1)?.status_code,426)
    }
    const { poll_id,poll_secret,authorize_url } = (await request(cli+'/start',200,'',{})).data
    sensitive.push(poll_id,poll_secret)
    const flow = await begin(new URL(authorize_url).search.slice(1),'d4u_staff_iam_cli_tx')
    const { res } = await request(flow.path,200,flow.tx+'; '+root)
    assert.equal(sidHeader(res),'')
    const poll = () => request(cli+'/poll',200,'',{ poll_id,poll_secret })
    const { access_token,user } = (await poll()).data
    assert.equal(user.user_id,adminId)
    assert.equal((await poll()).data.status,'expired')
    sensitive.push(access_token)
    const bearer = { authorization:'Bearer '+access_token }
    const count = validations
    const version = { 'x-d4u-cli-version':'0.13.0','x-d4u-cli-command':'whoami' }
    assert.equal((await request(whoami,426,'',undefined,bearer)).data.code,'CLI_UPGRADE_REQUIRED')
    await request(whoami,426,'',undefined,{ ...bearer,'x-d4u-cli-version':'0.2.0' })
    await request(whoami,401,root,undefined,version)
    assert.deepEqual((await request(whoami,200,'',undefined,{ ...bearer,...version })).data.cli_domains,['catalog','reviews','daily'])
    const read = records.at(-1)!
    assert.equal(read.actor_id,adminId)
    assert.equal(read.actor_name,'First')
    assert.equal(read.cli_command,'whoami')
    assert.equal(read.cli_version,'0.13.0')
    assert.equal(read.source_channel,'cli')
    await request('/admin/catalog-cli/products/upsert',[400,422],'',{},{...bearer,...version,'x-d4u-cli-command':'catalog push'})
    assert.equal(records.at(-1)?.actor_id,adminId)
    assert.equal(records.at(-1)?.cli_command,'catalog push')
    const audit = '/admin/staff/audit-logs'
    await request(audit,403,'',undefined,bearer)
    await request(audit,403,'',undefined,{'x-d4u-integration-key':'invalid'})
    await pg.query('INSERT INTO public.d4u_staff_audit_log SELECT * FROM jsonb_populate_record(NULL::public.d4u_staff_audit_log,$1)',[JSON.stringify(read)])
    const page = await request(audit+'?source_channel=cli&q=First&outcome=success&http_method=GET',200,root)
    assert.equal(page.res.headers.get('cache-control'),'private, no-store')
    assert.equal(page.data.limit,50)
    assert.equal(page.data.count,1)
    assert.equal(page.data.logs[0].actor_id,adminId)
    assert.equal((await request(audit+'?offset=1',200,root)).data.logs.length,0)
    await request(audit+'?limit=101',400,root)
    await t.test('Stories API with CLI IAM, PGlite, audit and signed revalidation',async subtest=>{
      await exerciseStories(subtest,pg,request,adminId,root,bearer,version)
    })
    for (const domain of ['reviews','daily']) {
      for (const action of ['prepare','complete']) {
        await request('/admin/catalog-cli/'+domain+'/media/'+action,413,'',{ extra:'x'.repeat(4096) },{ ...bearer,...version })
      }
    }
    await request('/admin/orders',401,'',undefined,bearer)
    await request(me,401,'',undefined,bearer)
    await request(cli+'/logout',200,'',{},bearer)
    await request(whoami,401,'',undefined,{ ...bearer,...version })
    await request(me,200,root)
    assert.equal(validations,count)
  })

  const same = { origin:base }
  await t.test('local directory, IAM outage, no unauthorized records, preview and version conflicts',async () => {
    const start = validations
    mode='offline'
    const directory = (await request(admin+'/directory',200,root)).data
    assert.equal(directory.people.length,2)
    assert.equal((await request(admin+'/roles',200,root)).data.roles.length,0)
    await Promise.all(Array.from({length:15},()=>request(me,200,root)))
    assert.equal(validations,start)
    mode=''
    subject='second'
    const denied = await begin()
    assert.equal((await request(denied.path,302,denied.tx)).location,'/app/login?iam_error=access_denied')
    assert.equal((await pg.query('SELECT * FROM d4u_staff_iam_binding')).rows.length,1)
    assert.equal((await pg.query('SELECT * FROM "user"')).rows.length,1)
    const role = {name:'View',description:'',permissions:['orders'],subjects:[{type:'person',id:'open-second'}]}
    const body = {role,revision:directory.revision}
    const preview = { ...body,action:'createRole' }
    await request(admin+'/preview',403,root,preview)
    assert.equal((await request(admin+'/preview',200,root,preview,same)).data.totalGained,1)
    const saved = (await request(admin+'/roles',200,root,body,same)).data
    assert.equal((await request(admin+'/roles',409,root,body,same)).data.code,'STAFF_ACCESS_CONFLICT')
    assert.equal((await request(admin+'/roles/'+saved.role.id,200,root)).data.role.name,'View')
    const second = await login('second')
    await request('/admin/staff/audit-logs',403,second)
    await request(admin+'/directory',403,second)
    assert.equal(records.at(-1)?.actor_open_id,'open-second')
    assert.equal(records.at(-1)?.outcome,'denied')
    assert.deepEqual((await request(me,200,second)).data.grant.pages,['orders'])
    const employee = admin+'/employees', openId='open-second'
    const current = (await request(employee+'/detail',200,root,{openId},same)).data
    assert.equal(current.employee.effective.sources.orders[0].type,'person')
    const contacts = '/admin/store-management/contact-channels'
    await request(contacts,403,second)
    await request(contacts,403,second,{},same)
    const originalSettings = (await request(contacts,200,root)).data
    const readerRole = { ...role,permissions:['content-read'] }
    const reader = (await request(admin+'/roles/'+saved.role.id,200,root,
      {revision:current.revision,role:readerRole},same,'PUT')).data
    const browser = await begin()
    assert.equal((await request(browser.path,302,browser.tx)).location,'/app/login?iam_error=access_denied')
    for (const path of ['/admin/orders','/admin/customers','/admin/payment-bills','/admin/products',admin+'/roles']) {
      await request(path,403,second)
      await request(path,403,second,{},same)
    }
    const cli = prefix+'/cli'
    const { poll_id,poll_secret,authorize_url } = (await request(cli+'/start',200,'',{})).data
    const flow = await begin(new URL(authorize_url).search.slice(1),'d4u_staff_iam_cli_tx')
    assert.equal(sidHeader((await request(flow.path,200,flow.tx)).res),'')
    const { access_token,user } = (await request(cli+'/poll',200,'',{poll_id,poll_secret})).data
    assert.deepEqual(user.cli_domains,['content_read'])
    const bearer = {authorization:'Bearer '+access_token,'x-d4u-cli-version':'0.13.0'}
    await request('/admin/catalog-cli/whoami',200,'',undefined,bearer)
    await request('/admin/catalog-cli/products/upsert',403,'',{},bearer)
    await request('/admin/catalog-cli/stories',403,'',undefined,bearer)
    const storyRole = { ...role,permissions:['stories-edit','catalog-read','content-read'] }
    const storyEditor = (await request(admin+'/roles/'+saved.role.id,200,root,
      {revision:reader.revision,role:storyRole},same,'PUT')).data
    const storyLogin = await begin()
    const refused = await request(storyLogin.path,302,storyLogin.tx)
    assert.equal(refused.location,'/app/login?iam_error=access_denied')
    assert.equal(sidHeader(refused.res),'')
    await request('/admin/orders',403,second)
    await request('/admin/catalog-cli/stories',200,'',undefined,bearer)
    await request('/admin/catalog-cli/stories/homepage/publish',403,'',{},bearer)
    await request('/admin/orders',401,'',{},bearer)
    await request(cli+'/logout',200,'',{},bearer)
    const manager = (await request(admin+'/roles/'+saved.role.id,200,root,
      {revision:storyEditor.revision,role:{...role,permissions:['for-you-manage']}},same,'PUT')).data
    const pinLogin = await begin()
    const pinRefused = await request(pinLogin.path,302,pinLogin.tx)
    assert.equal(pinRefused.location,'/app/login?iam_error=access_denied')
    assert.equal(sidHeader(pinRefused.res),'')
    await request('/admin/orders',403,second)
    const editorRole = { ...role,permissions:['contact-channels-edit'] }
    let revision = (await request(admin+'/roles/'+saved.role.id,200,root,
      {revision:manager.revision,role:editorRole},same,'PUT')).data.revision
    assert.deepEqual((await request(me,200,second)).data.grant.pages,['contact-channels-edit'])
    const inherited = (await request(contacts,200,second)).data
    assert.deepEqual(inherited,originalSettings)
    const published = (await request(contacts,200,second,{revision:inherited.version,value:inherited.value},same)).data
    assert.equal(published.source,'contact_channels')
    await request(contacts,200,root,{revision:published.version,value:published.value},same)
    for (const path of ['website','payments','payment-connections','payment-policy'])
      await request('/admin/store-management/'+path,403,second,{},same)
    await request('/admin/orders',403,second,{},same)
    await request(admin+'/roles',403,second,{},same)
    for (const permission of ['email-log','custom_order.finance','store-settings','contact-channels-edit']) {
      revision = (await request(employee,200,root,{openId,revision,employee:{
        roleIds:[],directGrant:{isSuperAdmin:false,permissions:[permission]}}},same,'PUT')).data.revision
      const edit = permission==='contact-channels-edit'
      await request(contacts,edit || permission==='store-settings' ? 200 : 403,second)
      await request(contacts,edit ? 200 : 403,second,{revision:published.version,value:published.value},same)
    }
    const all = (await request(admin+'/roles',200,root)).data.permissionCodes
    assert.equal(all.length,35)
    assert.ok(all.includes('for-you-select') && all.includes('for-you-manage'))
    assert.ok(['stories-read','stories-edit','stories-publish'].every(code => all.includes(code)))
    await request('/admin/promotions',403,second)
    await request('/admin/price-lists',403,second,{},same)
    revision = (await request(employee,200,root,{openId,revision,employee:{
      roleIds:[],directGrant:{isSuperAdmin:false,permissions:all}}},same,'PUT')).data.revision
    const full = (await request(me,200,second)).data.grant
    assert.equal(full.super_admin,false)
    assert.ok(full.pages.includes('promotions') && full.pages.includes('inventory'))
    for (const path of [admin+'/roles',admin+'/employees','/admin/staff/audit-logs'])
      await request(path,403,second)
    for (const path of [admin+'/roles',admin+'/employees/revoke','/admin/products/batch','/admin/inventory-items/batch'])
      await request(path,403,second,{},same)
    await request('/admin/inventory-items/i1/location-levels/l1',403,second,{stocked_quantity:1,metadata:{}},same)
    await request('/admin/store-management/daily-sync',400,second,{mode:'invalid'},same)
    await request('/admin/products',403,second,{status:'published'},same)
    const updated = await request(employee,200,root,{openId,revision,employee:{
      roleIds:[],directGrant:{isSuperAdmin:false,permissions:['products']}}},same,'PUT')
    assert.deepEqual((await request(me,200,second)).data.grant.pages,['products'])
    await request('/admin/order-progress-links/customers/search?q=CUS1',403,second)
    await request('/admin/order-progress-links',403,second,{},same)
    await request('/admin/order-progress-links/OPL_1/revoke',403,second,{},same)
    await request(employee+'/revoke',409,root,{openId,revision:current.revision},same)
    const ended = (await request(employee+'/revoke',200,root,{openId,revision:updated.data.revision},same)).data
    assert.equal(ended.revoked,1)
    await request(me,401,second)
    await request(admin+'/roles/'+saved.role.id,200,root,{revision:ended.revision},same,'DELETE')
    subject='first'
  })

  await t.test('products-publish is status-only through the IAM router and commits an attributable audit',async () => {
    const id = 'prod_ring', path = '/admin/products/'+id+'/status'
    const publish = {status:'published'}, draft = {status:'draft'}
    const second = await login('second')
    const roles = (await request(admin+'/roles',200,root)).data
    assert(roles.permissionCodes.includes('products-publish'))
    assert((await request(me,200,root)).data.grant.pages.includes('products-publish'))
    await request(path,403,second,publish,same) // products, including implied catalog-read
    const role = {name:'Publish',description:'',permissions:['products-publish'],subjects:[]}
    const saved = (await request(admin+'/roles',200,root,{role,revision:roles.revision},same)).data
    const employee = {roleIds:[saved.role.id],directGrant:{isSuperAdmin:false,permissions:[]}}
    await request(admin+'/employees',200,root,{openId:'open-second',revision:saved.revision,employee},same,'PUT')
    assert.deepEqual((await request(me,200,second)).data.grant.pages,['products-publish'])
    await request(path,401,'',publish,same)
    await request(path,403,second,publish) // missing origin
    await request('/admin/products/'+id,403,second,publish,same)
    await request('/admin/products/'+id,403,second,undefined,same,'DELETE')
    await request('/admin/products/'+id+'/variants',403,second,{title:'Other'},same)
    await request('/admin/products/batch',403,second,{update:[{id,...publish}]},same)
    for (const body of [{},[],{status:'proposed'},{status:'rejected'},{status:1},
      ...['title','handle','metadata','variants','prices','inventory_quantity','id'].map(key=>({...publish,[key]:{}}))])
      await request(path,400,second,body,same)

    await pg.exec(`CREATE TABLE product(id text PRIMARY KEY,status text,handle text,metadata jsonb,deleted_at timestamptz);
      CREATE TABLE product_variant(product_id text,sku text,metadata jsonb,deleted_at timestamptz);
      INSERT INTO product VALUES ('prod_ring','draft','ring',null),('prod_custom','draft','d4u-custom-jewelry-generic',null),
        ('prod_flag','draft','flag','{"d4u_generic_custom_product":true}'),
        ('prod_internal','draft','internal','{"internal_only":"1"}'),
        ('prod_sku','draft','renamed',null),('prod_variant','draft','variant',null),('prod_review','proposed','review',null);
      INSERT INTO product_variant VALUES ('prod_sku','CUSTOM-JEWELRY-GENERIC',null),('prod_variant','sku','{"internal_only":true}')`)
    const writes: unknown[] = []
    scope.register('product',asValue({
      baseRepository_:{transaction:(run:Function)=>pg.transaction(async tx=>run({
        async execute(sql:string,args:unknown[]) {
          let i=0
          return (await tx.query(sql.replace(/\?/g,()=>'$'+(++i)),args)).rows
        },
        async flush(){},
      }))},
      async updateProducts(productId:string,patch:{status:string},{transactionManager}) {
        writes.push({productId,patch})
        return (await transactionManager.execute('UPDATE product SET status=? WHERE id=? RETURNING status',
          [patch.status,productId]))[0]
      },
    }))
    for (const key of ['custom','flag','internal','sku','variant']) {
      const protectedPath = path.replace('prod_ring','prod_'+key)
      await request(protectedPath,403,second,publish,same)
      await request(protectedPath,403,root,publish,same)
      await request(protectedPath,403,second,draft,same)
    }
    await request(path.replace('ring','review'),409,second,publish,same)
    await request(path.replace('ring','missing'),404,second,publish,same)
    const before = records.length
    assert.deepEqual((await request(path,200,second,publish,same)).data,{product:{id,...publish}})
    assert.deepEqual((await request(path,200,root,draft,same)).data,{product:{id,...draft}})
    assert.equal(records.length,before) // no duplicate queue rows
    assert.deepEqual(writes,[{productId:id,patch:publish},{productId:id,patch:draft}])
    const rows = (await pg.query<StaffAuditLog>('SELECT * FROM d4u_staff_audit_log WHERE resource_id=$1',[id])).rows
    assert.equal(rows.length,2)
    for (const [who,from,to] of [['open-second','draft','published'],['open-first','published','draft']]) {
      const row = rows.find(r=>r.actor_open_id===who)!
      assert(row.actor_id)
      assert.equal(row.actor_type,'staff')
      assert.deepEqual(row.safe_summary_json,{body_keys:['status'],query_keys:[],product_id:id,before_status:from,after_status:to})
    }
    await pg.exec('ALTER TABLE d4u_staff_audit_log ADD CONSTRAINT reject_new_audit CHECK(false) NOT VALID')
    await request(path,500,second,publish,same)
    assert.deepEqual((await pg.query('SELECT status FROM product WHERE id=$1',[id])).rows,[draft])
    await pg.exec('ALTER TABLE d4u_staff_audit_log DROP CONSTRAINT reject_new_audit')
    await pg.query("UPDATE d4u_staff_directory_employee SET departed=true,listed=false WHERE open_id='open-second'")
    await request(path,403,second,publish,same)
    await pg.query("UPDATE d4u_staff_directory_employee SET departed=false,listed=true WHERE open_id='open-second'")
    const current = (await request(admin+'/roles',200,root)).data
    await request(admin+'/roles/'+saved.role.id,200,root,{
      role:{...role,permissions:['catalog-read'],subjects:[{type:'person',id:'open-second'}]},revision:current.revision,
    },same,'PUT')
    await request(path,403,second,publish,same)
    subject='first'
  })

  await t.test('callback fails closed on invalid validation responses',async () => {
    for (mode of ['offline','500','403','malformed','schema','issuer','iam','401']) {
      const flow = await begin()
      const failed = await request(flow.path,503,flow.tx)
      assert.equal(failed.data.code,'IAM_UNAVAILABLE')
    }
    mode=''
    await request(me,200,root)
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

  await t.test('application projection keys are separate and each waiter owns its nested objects',async () => {
    const sid = root.split('=')[1], count = validations
    const [a,b,c] = await Promise.all([true,true,false].map(apps => validateSession(config,sid,apps,true)))
    assert(a && a !== 'forbidden' && b && b !== 'forbidden' && c && c !== 'forbidden')
    assert.equal(validations-count,0)
    assert.equal(c.applications,undefined)
    assert.deepEqual(a,b)
    assert.notEqual(a.context.user_metadata.iam,b.context.user_metadata.iam)
    assert.notEqual(a.profile,b.profile)
    assert.notEqual(a.applications![0],b.applications![0])
  })

  await t.test('expired local sessions fail closed without refreshing or validating online',async () => {
    const jar = await login('first')
    const count = validations
    await pg.query('UPDATE d4u_staff_iam_session SET expires_at=now() WHERE session_token_hash=$1',[sha256(jar.split('=')[1])])
    const { res } = await request(me,401,jar)
    assert.equal(cookie(res,'d4u_staff_iam_sid'),'d4u_staff_iam_sid=')
    assert.equal(validations,count)
    assert.equal(rotations,0)
  })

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
    assert.equal((await pg.query('SELECT * FROM d4u_staff_iam_revoked_session')).rows.length,3)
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

  await t.test('a tombstone recorded during login blocks session creation',async t => {
    t.after(() => { beforeValidate=undefined })
    const flow = await begin()
    beforeValidate = async () => {
      await pg.query(`INSERT INTO d4u_staff_iam_revoked_session(issuer,iam_session_id,source)
        VALUES ($1,$2,'push')`,[config.issuer,Array.from(users.values()).at(-1).sessionId])
    }
    assert.equal((await request(flow.path,302,flow.tx)).location,'/app/login?iam_error=access_denied')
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

    await t.test('client, transaction bounds, error routing, denied grant and state replay',async () => {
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
      assert.equal(pending.location,consoleOrigin+'/login?iam_error=access_denied')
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
      assert.equal((await request(pending.path,302,pending.tx)).location,baseUrl+'/login?iam_error=access_denied')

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

    await t.test('BFF writes, local authentication and logout leave customer and native sessions intact',async () => {
      renewable=true
      const { body,sid } = await handoff()
      assert.deepEqual((await request(exchange,200,'',body,bff)).data,
        { sid,return_to:returnTo,max_age_ms:config.cookieMaxAgeMs })
      const customer = cookie((await request('/fixture/customer',200)).res,'connect.sid')
      const identity = (await request('/fixture/check/customer',200,customer)).data
      assert.equal(identity.actor_type,'customer')
      const jar = customer+'; d4u_staff_iam_sid='+sid
      const grant = { action:'createRole',revision:(await request(admin,200,root)).data.revision,
        role:{ name:'Test',description:'',subjects:[],permissions:[] } }
      const count = validations
      for (const headers of [{ origin:consoleOrigin },{ origin:consoleOrigin,authorization:'Bearer unrelated' },
        { ...write,[key]:randomToken() },bff,{ ...bff,origin }] as Record<string,string>[])
        await request(admin+'/preview',403,jar,grant,headers)
      assert.equal(validations,count)
      const saved = await request(admin+'/preview',200,jar,grant,{ ...write,authorization:'Bearer unrelated' })
      assert.equal(saved.data.totalAffected,0)
      assert.equal(saved.res.headers.get('x-d4u-staff-iam-max-age-ms'),null)
      assert.equal(validations,count)
      assert.equal((await request(me,200,jar,undefined,{ ...bff,authorization:'Basic sk_fixture' })).data.auth_provider,'staff-iam')
      assert.deepEqual((await request('/fixture/check/customer',200,customer)).data,identity)
      const hash = sha256(sid)
      await request(me,200,jar,undefined,bff)
      assert.equal(rotations,0)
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

  await t.test('Woo Mobile under staff IAM',async t => {
    const savedEnv = { ...process.env }, savedAdminId = adminId
    t.after(() => {
      process.env = savedEnv
      adminId = savedAdminId
      scope.register('auth',asValue(services.auth))
    })
    const shop = 'https://shop.test', pwd = randomToken()
    Object.assign(process.env,{ WOO_MOBILE_ENABLED:'true', STOREFRONT_URL:shop, STAFF_PASSWORD_LOGIN_ENABLED:'true' })
    const accounts = new Map([['reply@365d4u.com','reply'],['support@365d4u.com','support'],['other@365d4u.com','other']])
    const pwdHash = await hashScryptPassword(pwd,{ logN:10,r:8,p:1 })
    for (const [email,user_id] of accounts) {
      const authId = 'identity_'+user_id
      await pg.query(`INSERT INTO auth_identity(id,app_metadata) VALUES ($1,$2::jsonb) ON CONFLICT (id) DO NOTHING`,[authId,JSON.stringify({ user_id })])
      await pg.query(`INSERT INTO provider_identity(id,entity_id,provider,auth_identity_id,provider_metadata) VALUES ($1,$2,'emailpass',$3,$4::jsonb) ON CONFLICT (id) DO NOTHING`,['prov_'+user_id,email,authId,JSON.stringify({ password:pwdHash })])
    }
    const login = '/wp-login.php', nonce = '/wp-admin/admin-ajax.php?action=rest-nonce'
    const profile = '/wp-json/wp/v2/users/me'
    const bind = (id:string,appId:string|null) => pg.query(`INSERT INTO d4u_staff_iam_binding
      (id,issuer,subject,user_id,upstream_provider,upstream_app_id,upstream_subject,display_name)
      VALUES ($1,$2,$1,$1,'feishu',$3,$1,$1)`,[id,config.issuer,appId])
    for (const [email,id] of accounts) await t.test(id==='other'
      ? 'Only live IAM permissions apply to an employee, including after departure'
      : id+' can pair and use existing devices without gaining admin or CLI access',async () => {
      await pg.query('INSERT INTO "user"(id,email) VALUES($1,$2)',[id,email])
      const grant = { enabled:true, super_admin:id==='support', create_invoices:true,
        pages:id==='support' ? [] : ['orders','invoices'] }
      await pg.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)',
        ['grant_'+id,'staff:'+id,JSON.stringify(grant)])
      const paired = await issueWooMobilePassword({id,email,first_name:'',last_name:''},'Existing device')
      const credentials = (password:string) => ({ authorization:'Basic '+Buffer.from(email+':'+password).toString('base64') })
      const existing = credentials(paired.password)
      const signIn = (status:number,password=pwd) => request(login,status,'',{log:email,pwd:password},{origin:shop})
      if (id==='other') {
        await request(profile,403,'',undefined,existing)
        await bind(id,config.appId)
        await pg.exec(`INSERT INTO d4u_staff_directory_employee(upstream_provider,upstream_app_id,open_id,listed)
          VALUES ('feishu','fixture-app','other',true);
          INSERT INTO d4u_staff_direct_grant(upstream_provider,upstream_app_id,open_id,permissions)
          VALUES ('feishu','fixture-app','other','{orders}')`)
        await request(profile,200,'',undefined,existing)
        await request('/wp-json/wc/v3/orders',403,'',{status:'auto-draft'},existing)
        await pg.exec("UPDATE d4u_staff_directory_employee SET listed=false,departed=true WHERE open_id='other'")
        await request(profile,403,'',undefined,existing)
        assert.match((await signIn(200)).text,/login_error/)
        return
      }
      assert.equal((await request(profile,200,'',undefined,existing)).data.email,email)
      await request('/wp-json/wc/v3/orders/99?_fields=date_modified_gmt',200,'',undefined,existing)
      assert.equal((await requireWooMobileStaff({headers:existing},'create')).canReadShopOrders,true)
      assert.match((await signIn(200,randomToken())).text,/login_error/)
      const jar = cookie((await signIn(302)).res,'__Host-woo-mobile-login')
      assert.ok(jar)
      const token = (await request(nonce,200,jar)).text
      const device = (await request(profile+'/application-passwords',201,jar,{name:'Woo'},
        {origin:shop,'x-wp-nonce':token})).data
      const basic = credentials(device.password)
      assert.equal((await request(profile,200,'',undefined,basic)).data.email,email)
      await request('/admin/orders',401,jar,undefined,basic)
      await request('/admin/catalog-cli/whoami',401,jar,undefined,{...basic,'x-d4u-cli-version':'0.13.0'})
      adminId = id
      const native = cookie((await request('/fixture/emailpass',200)).res,'connect.sid')
      await request('/admin/orders',403,native)
      process.env.STAFF_PASSWORD_LOGIN_ENABLED='false'
      assert.match((await signIn(200)).text,/login_error/)
      await request(nonce,401,jar)
      await request(profile,200,'',undefined,basic)
      process.env.STAFF_PASSWORD_LOGIN_ENABLED='true'
      // Even a legacy, unscoped binding prevents the use of a local grant.
      await bind(id,null)
      await request(profile,401,'',undefined,existing)
      assert.match((await signIn(200)).text,/login_error/)
      await pg.query('DELETE FROM d4u_staff_iam_binding WHERE user_id=$1',[id])
      await pg.query(`UPDATE d4u_content_record SET payload=jsonb_set(payload,'{enabled}','false') WHERE key=$1`,['staff:'+id])
      await request(profile,401,'',undefined,basic)
      assert.match((await signIn(200)).text,/login_error/)
      await pg.query(`UPDATE d4u_content_record SET payload=$1,deleted_at=now() WHERE key=$2`,[JSON.stringify(grant),'staff:'+id])
      await request(profile,401,'',undefined,existing)
    })
  })

  await t.test('encrypted persistence, redacted logs and migration rollback preserve data',async () => {
    const read = async () => JSON.stringify(await Promise.all(['login_state','binding','session','revoked_session','console_handoff']
      .map(async name => (await pg.query('SELECT * FROM d4u_staff_iam_'+name+' ORDER BY 1')).rows)))
    const before = await read()
    assert(!logs.join('\n').includes('open-second'))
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
