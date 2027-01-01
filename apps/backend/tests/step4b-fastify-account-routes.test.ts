import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { Pool } from 'pg'
import { activeSharedPoolCount, closeSharedPools, sharedPool } from '../src/db/pool'
import { signHs256Jwt } from '../src/lib/auth/jwt'
import { closeChatSourcePools } from '../src/adapters/chat-sources'
import { legacyContentService } from '../src/modules/legacy-content'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { iamClient } from '../src/modules/staff-iam/client'
import { iamConfig } from '../src/modules/staff-iam/config'
import { Migration20261214150000 } from '../src/modules/staff-iam/migrations/Migration20261214150000'
import { Migration20261214210000 } from '../src/modules/staff-iam/migrations/Migration20261214210000'
import { Migration20261216210000 } from '../src/modules/staff-iam/migrations/Migration20261216210000'
import { Migration20261220180000 } from '../src/modules/staff-iam/migrations/Migration20261220180000'
import { createFastifyCoprocess } from '../src/server/core/coprocess'
import { createRouteMatcher, FASTIFY_COPROCESS_ROUTES, STEP4B_FASTIFY_ROUTES } from '../src/server/core/routes-manifest'
import { guestFavoriteTokenHeader } from '../src/shared/contracts'
import { migrateFavorites } from './storefront-fixture'

const src = join(__dirname, '../src')
const retained = [
  ['GET', '/store/account/orders/payment-requests'],
  ['GET', '/store/customers/me/active-cart'],
  ['POST', '/store/tracking/attribution'],
  ['POST', '/store/track/confirm'],
  ['POST', '/store/feedback'],
  ['GET', '/store/order-center/orders'],
  ['POST', '/store/payments/intents'],
  ['GET', '/store/invoices/link'],
  ['POST', '/store/payment-cards/returns/confirm'],
  ['POST', '/store/checkout/attempts'],
  ['POST', '/store/carts/cart_1'],
  ['POST', '/webhooks/oceanpayment'],
  ['POST', '/hooks/payment/paypal_paypal'],
  ['POST', '/wp-json/cus365d/v1/auto_create_order'],
  ['GET', '/wp-json/cus365d/v1/get_order_status'],
  ['GET', '/wp-json/wc/v3/orders'],
  ['GET', '/payit/42/mo_1234567'],
  ['POST', '/store/account/profile'],
  ['GET', '/store/account/orders/unified/item/extra'],
]

test('Step 4B boundaries, exact method ownership, fallback coverage and retained Express paths', () => {
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!/^(server|modules|lib)\/.*\.ts$/.test(file) || file.startsWith('lib/woocommerce-')) continue
    const code = readFileSync(join(src, file), 'utf8')
    for (const [, spec] of code.matchAll(/(?:from\s*|import\s*(?:\(\s*)?|require\(\s*)['"]([^'"]+)['"]/g)) {
      assert.doesNotMatch(spec, /(?:compat\/woo-mobile|plugins\/woo-compat)/, file)
      if (file.startsWith('server/')) assert.doesNotMatch(spec, /^@medusajs\//, file)
      if (file.startsWith('server/store/')) assert.doesNotMatch(spec, /\/admin(?:\/|$)/, file)
      if (file.startsWith('server/admin/')) assert.doesNotMatch(spec, /^(?:\.\.\/store\/)|\/server\/store\//, file)
    }
    if (file.startsWith('server/')) assert.doesNotMatch(code, /new\s+(?:pg\.)?Pool\s*\(/, file)
  }
  const matcher = createRouteMatcher()
  for (const [routes, entries, count] of [
    [STEP4B_FASTIFY_ROUTES, 40, 44], [FASTIFY_COPROCESS_ROUTES, 263, 286],
  ] as const) {
    assert.equal(routes.length, entries)
    const methods = routes.flatMap(e => e.methods.map(m => m + ' ' + e.pattern))
    assert.equal(methods.length, count)
    assert.equal(new Set(methods).size, count)
  }
  assert.equal(STEP4B_FASTIFY_ROUTES.filter(e => e.pattern.startsWith('/store/account/')).length, 29)
  for (const entry of STEP4B_FASTIFY_ROUTES) {
    const file = join(src, 'api', entry.pattern.replace(/:(\w+)/g, '[$1]'), 'route.ts')
    assert.ok(existsSync(file), file)
    const path = entry.pattern.replace(/:\w+/g, 'test_value')
    for (const method of entry.methods) {
      assert.equal(matcher.match(method, path + '/?ignored=1'), entry)
      assert.equal(matcher.match('OPTIONS', path, { 'access-control-request-method': method }),
        entry.corsScope ? entry : undefined)
    }
  }
  for (const [method, path] of retained) {
    assert.equal(matcher.match(method, path + '?query=1'), undefined, path)
    assert.equal(matcher.match('OPTIONS', path, { 'access-control-request-method': method }), undefined, path)
  }
  // Check every Express route file outside the new list, including dynamic paths.
  const added = createRouteMatcher(STEP4B_FASTIFY_ROUTES)
  const api = join(src, 'api')
  for (const file of readdirSync(api, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('/route.ts')) continue
    const pattern = '/' + file.slice(0, -'/route.ts'.length).replace(/\[(\w+)\]/g, ':$1')
    if (STEP4B_FASTIFY_ROUTES.some(e => e.pattern === pattern)) continue
    for (const method of ['GET', 'PATCH', 'POST', 'PUT', 'DELETE']) {
      assert.equal(added.match(method, pattern.replace(/:\w+/g, 'sample')), undefined, pattern)
    }
  }
})

const secret = 'step4b-test-jwt-key-only-local-fixture'
const claims = {
  actor_type: 'customer', actor_id: 'cus_test', auth_identity_id: 'auth_1',
  app_metadata: { d4u_account_access: true, d4u_family_id: 'family', d4u_session_version: 2 },
}
const bearer = (extra = {}) => 'Bearer ' + signHs256Jwt({ ...claims, ...extra }, secret)
const key = { 'x-publishable-api-key': 'pk_test' }
const member = { ...key, authorization: bearer() }
const invalid = { ...key, authorization: 'Bearer invalid' }
const origin = 'https://staff.example.test'

async function fixture(t: TestContext) {
  const env = { ...process.env }
  const pg = new PGlite()
  t.after(async () => {
    await closeChatSourcePools()
    await closeSharedPools()
    await pg.close()
    process.env = env
  })
  Object.assign(process.env, {
    NODE_ENV: 'test', BUSINESS_ENVIRONMENT: 'test', JWT_SECRET: secret,
    DATABASE_URL: 'postgres://step4b.invalid/test', ORDER_PROGRESS_LINK_TOKEN: 'local-secret',
    ORDER_PROGRESS_PAYMENT_ENABLED: 'false', LIVE_CHAT_REQUIRE_ORDER_ENABLED: 'false',
    ANALYTICS_STORE_OUTBOX_EVENTS: 'lead', TRACKING_DELIVERY_ENGINE: 'legacy',
    STAFF_IAM_ENABLED: 'true', STAFF_CONSOLE_ORIGIN: '', STAFF_CONSOLE_BASE_PATH: '',
    IAM_ISSUER: 'https://iam.example.test', IAM_RESOURCE: origin + '/resource',
    IAM_INTERNAL_RESOURCE: origin + '/internal', IAM_REDIRECT_URI: origin + '/auth/staff/iam/callback',
    IAM_CLIENT_ID: 'step4b-client', IAM_CLIENT_SECRET: 'fixture', IAM_SCOPES: 'openid',
    STAFF_IAM_TOKEN_ENCRYPTION_KEY: 'x'.repeat(64), STAFF_IAM_UPSTREAM_APP_ID: 'local',
    STOREFRONT_PUBLIC_ORIGIN: 'https://shop.example.test',
  })
  await pg.exec(`
    CREATE TABLE customer(id text PRIMARY KEY, email text, first_name text, has_account boolean,
      deleted_at timestamptz, updated_at timestamptz);
    INSERT INTO customer VALUES ('cus_test', 'member@example.test', 'Alice', true);
    CREATE TABLE auth_identity(id text, app_metadata jsonb, deleted_at timestamptz);
    CREATE TABLE customer_address(id text, customer_id text, city text, deleted_at timestamptz,
      address_name text, company text, first_name text, last_name text, address_1 text, address_2 text,
      country_code text, province text, postal_code text, phone text, is_default_shipping boolean,
      is_default_billing boolean, created_at timestamptz, updated_at timestamptz);
    CREATE TABLE d4u_customer_google_challenge(token_hash text, nonce_hash text, expires_at timestamptz);
    INSERT INTO customer_address VALUES ('addr_1', 'cus_test', 'Rome'), ('addr_2', 'cus_other', 'Milan');
    CREATE TABLE d4u_customer_credential_state(customer_id text, session_version int, tokens_revoked_before timestamptz);
    INSERT INTO d4u_customer_credential_state VALUES ('cus_test', 2);
    CREATE TABLE d4u_customer_refresh_session(customer_id text, family_id text, expires_at timestamptz,
      token_hash text, revoked_at timestamptz, rotated_at timestamptz, deleted_at timestamptz,
      revoke_reason text, rotation_receipt_ciphertext text, rotation_grace_until timestamptz);
    INSERT INTO d4u_customer_refresh_session VALUES ('cus_test','family',now()+interval '1 day');
    CREATE TABLE d4u_customer_auth_identity(customer_id text, provider text, deleted_at timestamptz,
      email_verified boolean, email_normalized text);
    CREATE TABLE d4u_custom_order(customer_id text, deleted_at timestamptz, status text, medusa_order_id text);
    CREATE TABLE d4u_content_record(id text PRIMARY KEY, key text, payload jsonb,
      created_at timestamptz, updated_at timestamptz, deleted_at timestamptz);
    CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
    CREATE TABLE product(id text PRIMARY KEY, metadata jsonb, status text, deleted_at timestamptz);
    INSERT INTO product VALUES ('prod_1', null, 'published');
    CREATE TABLE d4u_attribution_record(entity_type text, entity_id text);
    CREATE TABLE d4u_tracking_outbox_event(id text, event_id text UNIQUE, event_name text, source text,
      entity_type text, entity_id text, customer_id text, order_type text, payment_stage text, currency text,
      value_cents int, payload_json jsonb, max_retries int);
    CREATE TABLE "user"(id text PRIMARY KEY, email text, first_name text, last_name text,
      avatar_url text, metadata jsonb, created_at timestamptz, updated_at timestamptz, deleted_at timestamptz);
  `)
  await migrateFavorites(pg)
  for (const Migration of [Migration20261214150000, Migration20261214210000,
    Migration20261216210000, Migration20261220180000]) {
    const migration = new Migration(null!, null!)
    await migration.up()
    for (const sql of migration.getQueries()) await pg.query(String(sql))
  }
  await pg.exec(`
    INSERT INTO d4u_staff_directory_state(upstream_provider, upstream_app_id, directory_fresh, last_trusted_at)
      VALUES ('feishu','local',true,now());
    INSERT INTO d4u_staff_directory_employee(upstream_provider, upstream_app_id, open_id, name, listed)
      VALUES ('feishu','local','open-1','Staff',true);
    INSERT INTO d4u_staff_direct_grant(upstream_provider, upstream_app_id, open_id, permissions)
      VALUES ('feishu','local','open-1','{orders}');
  `)

  const creators: string[] = []
  let locks = 0
  const pool = sharedPool()
  const query = async (sql: string, values?: unknown[]) => {
    if (sql.includes('FROM api_key k')) return { rows: values?.[0] === 'pk_test'
      ? [{ id: 'key', token: 'pk_test', revoked_at: null, sales_channel_ids: ['sc_test'] }] : [] }
    // Simulate the order projection, row lock and insert. IAM and customer SQL run against PGlite.
    if (sql.startsWith('SELECT o.id order_id,')) {
      if (sql.includes('FOR UPDATE OF o')) locks++
      return { rows: [{ order_id: 'ord_test', order_no: '#123', fulfillment_mode: 'standard',
        native_id: 'cus_test', native_email: 'member@example.test', customer_no: 'WEB_ABCD',
        total_paid_cents: '0', aliases: [] }] }
    }
    if (sql.startsWith('WITH files AS')) return { rows: [] }
    if (sql.startsWith('WITH link AS (INSERT INTO public.d4u_content_record')) {
      creators.push(String(values![10]))
      return { rows: [{ expires_at: new Date(Date.now() + 60000) }] }
    }
    if (sql.includes(' AS active_identities')) return { rows: [{ denied: false }] }
    if (sql.includes(' AS truncated,')) return { rows: [] }
    if (sql.includes(' AS mirror_denied')) return { rows: [{ ids: [] }] }
    const result = await pg.query(sql, values)
    return { ...result, command: sql === 'COMMIT' ? 'COMMIT' : undefined }
  }
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'connect', async () => ({ query, release() {} }))
  t.mock.method(auditQueue, 'add', () => {})
  assert.equal(legacyContentService().db, pool)
  const flags = { FASTIFY_COPROCESS_ENABLED: 'true' }
  const coprocess = createFastifyCoprocess({
    env: flags, registerShutdown: false,
    cors: { storeCors: origin, adminCors: origin, authCors: origin },
  })
  await coprocess.prepare()
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ express: true, method: req.method, url: req.url, raw: Buffer.concat(chunks).toString() }))
    })
  })
  coprocess.attachToServer(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await coprocess.close()
  })
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const http = fetch
  const request = (path: string, headers: Record<string,string> = key, body?: unknown,
    method = body === undefined ? 'GET' : 'POST') => http(base + path, {
    method, redirect: 'manual', headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  return { request, pg, creators, flags, coprocess, locks: () => locks }
}

test('Step 4B real http.Server coprocess', async t => {
  const { request, pg, creators, flags, coprocess, locks } = await fixture(t)
  const profile = '/store/account/profile'
  const logout = '/store/account/auth/logout'
  const wishlist = '/store/customers/me/wishlist'
  const tracking = '/store/tracking/events'

  await t.test('all 44 routes registered, Store CORS, key and private account parser responses', async () => {
    for (const { pattern, methods } of STEP4B_FASTIFY_ROUTES) {
      for (const method of methods) assert.ok(coprocess.app.hasRoute({ method, url: pattern }), method + ' ' + pattern)
    }
    const preflight = await request(profile, { origin, 'access-control-request-method': 'PATCH' }, undefined, 'OPTIONS')
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
    assert.equal((await request(profile, {})).status, 400)
    assert.equal((await request(profile, { ...key, 'x-d4u-integration-key': 'crm' })).status, 403)
    for (const [body, status] of [['{"secret":"bad"', 400], ['x'.repeat(24577), 413]] as const) {
      const response = await request(profile, member, body, 'PATCH')
      assert.equal(response.status, status)
      assert.deepEqual(await response.json(), { code: 'INVALID_INPUT' })
      assert.equal(response.headers.get('cache-control'), 'private, no-store, max-age=0')
      assert.equal(response.headers.get('pragma'), 'no-cache')
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    }
  })

  await t.test('required Bearer, version and family revocation, ownership and wishlist writes', async () => {
    for (const headers of [key, invalid, { ...key, cookie: 'connect.sid=ignored' },
      { ...key, authorization: bearer({ actor_type: 'user' }) }, { ...key, authorization: bearer({ exp: 1 }) }]) {
      const r = await request(profile, headers)
      assert.equal(r.status, 401)
      assert.deepEqual(await r.json(), { message: 'Unauthorized' })
    }
    assert.deepEqual(await (await request(profile, { ...key, authorization: bearer({ mfa_enabled: true }) })).json(),
      { message: 'MFA verification is required to complete this request' })
    for (const app_metadata of [{ ...claims.app_metadata, d4u_session_version: 1 },
      { ...claims.app_metadata, d4u_family_id: 'revoked' }]) {
      const r = await request(profile, { ...key, authorization: bearer({ app_metadata }) })
      assert.equal(r.status, 401)
      assert.deepEqual(await r.json(), { code: 'SESSION_REVOKED' })
    }
    assert.equal((await (await request(profile, member)).json()).email, 'member@example.test')
    const updated = await request(profile, member, { first_name: 'Bob' }, 'PATCH')
    assert.equal((await updated.json()).first_name, 'Bob')
    const addresses = await (await request('/store/account/addresses', member)).json()
    assert.deepEqual(addresses.addresses.map((a: { id: string }) => a.id), ['addr_1'])
    const created = await request('/store/account/addresses', member, {
      first_name: 'Elena', last_name: 'Rossi', country_code: 'GB', city: 'London',
      address_1: '100 Street', phone: '+44 7911 123456', is_default_shipping: true,
    })
    assert.equal(created.status, 200)
    const path = '/store/account/addresses/' + (await created.json()).address.id
    const patch = await request(path, member, { city: 'Manchester' }, 'PATCH')
    assert.equal((await patch.json()).address.city, 'Manchester')
    assert.deepEqual(await (await request(path, member, undefined, 'DELETE')).json(), { ok: true })
    const foreign = await request('/store/account/addresses/addr_2', member, undefined, 'DELETE')
    assert.equal(foreign.status, 404)
    const gone = await request('/store/customers/me/legacy-orders', member)
    assert.equal(gone.status, 410)
    assert.deepEqual(await gone.json(), { code: 'GONE' })
    assert.equal((await request(wishlist)).status, 401)
    assert.equal((await request(wishlist, member, { product_id: 'prod_1', action: 'save' })).status, 200)
    assert.deepEqual(await (await request(wishlist, member)).json(), { ids: ['prod_1'] })
    assert.ok((await (await request(wishlist, member, { action: 'share' })).json()).token)
    const merge = wishlist + '/merge-guest'
    const big = await request(merge, member, 'x'.repeat(2049))
    assert.equal(big.status, 413)
    assert.equal(big.headers.get('pragma'), 'no-cache')
    const guest = await (await request('/store/guest-favorites/session', key, {})).json()
    assert.equal((await request(merge, { ...member, [guestFavoriteTokenHeader]: guest.token }, {})).status, 200)
  })

  await t.test('all protected account routes reject guests, public challenge enforces its IP budget', async () => {
    for (const { pattern, methods } of STEP4B_FASTIFY_ROUTES) {
      if (!pattern.startsWith('/store/account/') || pattern.includes('/auth/') || pattern.includes('/chat-notice/')) continue
      for (const method of methods) {
        const response = await request(pattern.replace(/:\w+/g, 'a'.repeat(128)), key, undefined, method)
        assert.equal(response.status, 401, method + ' ' + pattern)
      }
    }
    const challenge = '/store/account/auth/google/challenge'
    for (let i = 0; i < 30; i++) {
      const response = await request(challenge, key, {})
      assert.equal(response.status, 200)
      assert.equal((await response.json()).expires_in_seconds, 300)
    }
    const blocked = await request(challenge, key, {})
    assert.equal(blocked.status, 429)
    assert.ok(Number(blocked.headers.get('retry-after')) > 0)
  })

  await t.test('optional credentials, notice limiter and tracking actor propagation', async () => {
    const notice = '/store/account/chat-notice/invalid'
    assert.equal((await request(notice + '?guest=1')).status, 200)
    assert.equal((await request(notice, invalid)).status, 401)
    const guest = notice + '/guest-session'
    assert.equal((await request(guest, invalid, {})).status, 401)
    for (let i = 0; i < 12; i++) assert.equal((await request(guest, key, {})).status, 404)
    const limited = await request(guest, key, {})
    assert.equal(limited.status, 429)
    assert.ok(Number(limited.headers.get('retry-after')) > 0)

    assert.equal((await request(tracking, invalid, {})).status, 401)
    assert.equal((await request(tracking, key, 'x'.repeat(32769))).status, 413)
    for (const headers of [key, member]) {
      const event_id = randomUUID()
      const result = await request(tracking, headers, { event_id, event_name: 'lead', source: 'web',
        attribution: { anonymous_id: 'guest' } })
      assert.equal(result.status, 202)
      assert.equal(result.headers.get('cache-control'), 'no-store')
      assert.equal(result.headers.get('referrer-policy'), 'no-referrer')
      assert.deepEqual(await result.json(), { event_id, queued: true })
      const { rows } = await pg.query('SELECT entity_type, entity_id FROM d4u_tracking_outbox_event WHERE event_id=$1', [event_id])
      assert.deepEqual(rows, [headers === key ? { entity_type: 'session', entity_id: 'guest' }
        : { entity_type: 'customer', entity_id: 'cus_test' }])
    }
    const ignored = await request(tracking, { ...invalid, 'x-d4u-preview-mode': 'true' }, {})
    assert.equal(ignored.status, 202)
    assert.deepEqual(await ignored.json(), { ignored: true, queued: false, code: 'PREVIEW_IGNORED' })
  })

  await t.test('review scope, explicit credentials, no inflation and 4 KiB limits', async () => {
    const scope = { scope: 'store_review' }
    for (const path of ['/store/review-media-upload/prepare', '/store/review-media-upload/complete', '/store/review-video-upload']) {
      assert.equal((await request(path, key, {})).status, 401)
      assert.equal((await request(path, key, { ...scope, product_id: 'p' })).status, 401)
      assert.equal((await request(path, invalid, scope)).status, 401)
      assert.equal((await request(path, member, 'x'.repeat(4097))).status, 413)
      if (!path.includes('video')) {
        const compressed = await request(path, { ...member, 'content-encoding': 'gzip' }, {})
        assert.equal(compressed.status, 415)
        assert.equal(compressed.headers.get('referrer-policy'), 'no-referrer')
      }
      for (const headers of [key, member]) {
        const response = await request(path, headers, headers === key ? scope : {})
        assert.equal(response.status, path.endsWith('complete') ? 403 : 400)
        assert.equal(response.headers.get('cache-control'), 'no-store')
        if (path.endsWith('prepare')) assert.equal((await response.json()).code, 'INVALID_MEDIA_FILE')
      }
    }
  })

  await t.test('chat media streams the requested range and checks ownership before sending headers', async sub => {
    Object.assign(process.env, {
      ACCOUNT_CHAT_CRM_READ_URL: 'postgresql://fixture.invalid/crm_db', ACCOUNT_CHAT_CRM_CA_BASE64: 'Y2E=',
      ACCOUNT_CHAT_CRM_TLS_NAME: 'fixture.invalid', ACCOUNT_CHAT_WORKSPACE_ID: '1',
      FLOW_STUDIO_ORDERS_TOKEN: 'a'.repeat(43),
    })
    const file = 'https://img.3654u.top/crm/message/test.jpg'
    const conversation = { id: '5', account: '6', channel: 'instagram', last_at: new Date() }
    const attachments = [{ type: 'image', originalUrl: file }]
    // The shared pool is already mocked on the instance. Stub only the separate CRM replica.
    sub.mock.method(Pool.prototype, 'connect', async () => ({
      release() {},
      async query(sql: string) {
        if (sql.includes('AS payload FROM')) return { rows: [{ ...conversation, payload: [
          { id: '55', at: new Date(), kind: 'image', direction: 'inbound', attachments },
        ] }] }
        if (sql.includes('m.attachments')) return { rows: [{ ...conversation, attachments }] }
        return { rows: [] }
      },
    }))
    let revoke = false
    sub.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      if (url.endsWith('/storefront/crm-id')) return Response.json({ crm_id: '100' })
      assert.equal(url, file)
      assert.equal(new Headers(init.headers).get('range'), 'bytes=1-3')
      if (revoke) await pg.query('UPDATE d4u_customer_refresh_session SET revoked_at=now()')
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(Uint8Array.of(7))
          controller.enqueue(Uint8Array.of(8, 9))
          controller.close()
        },
      }), { status: 206, headers: { 'content-type': 'image/jpeg', 'content-length': '3', 'content-range': 'bytes 1-3/8' } })
    })
    const history = await request('/store/account/chat-history', member)
    assert.equal(history.status, 200)
    const { messages } = await history.json()
    const path = '/store/account/chat-history/media?key=' + messages[0].media[0].key
    const headers = { ...member, range: 'bytes=1-3' }
    const media = await request(path, headers)
    assert.equal(media.status, 206)
    assert.equal(media.headers.get('content-range'), 'bytes 1-3/8')
    assert.equal(media.headers.get('cache-control'), 'private, no-store')
    assert.equal(media.headers.get('pragma'), 'no-cache')
    assert.deepEqual([...new Uint8Array(await media.arrayBuffer())], [7, 8, 9])
    revoke = true
    try {
      const denied = await request(path, headers)
      assert.equal(denied.status, 401)
      assert.deepEqual(await denied.json(), { code: 'SESSION_REVOKED' })
    } finally {
      await pg.query('UPDATE d4u_customer_refresh_session SET revoked_at=NULL')
    }
  })

  await t.test('conditional device logout and real subsequent revocation', async () => {
    for (const body of [{ all_devices: true }, { current_device: true }]) {
      assert.equal((await request(logout, key, body)).status, 401)
      assert.equal((await request(logout, invalid, body)).status, 401)
    }
    const refresh = await request(logout, invalid, { refresh_token: 'unknown_token' })
    assert.deepEqual(await refresh.json(), { ok: true, revoked_count: 0 })
    assert.equal((await request(logout, member, { current_device: true })).status, 200)
    for (const path of [profile, wishlist, '/store/account/chat-notice/invalid']) {
      const denied = await request(path, member)
      assert.equal(denied.status, 401)
      assert.deepEqual(await denied.json(), { code: 'SESSION_REVOKED' })
    }
    assert.equal((await request(tracking, member, {})).status, 401)
    assert.equal((await request('/store/review-video-upload', member, { scope: 'store_review' })).status, 401)
  })

  await t.test('tracking IP throttling runs before optional authentication', async () => {
    let response: Response | undefined
    for (let i = 0; i <= 60; i++) {
      response = await request(tracking, invalid, {})
      if (response.status === 429) break
      assert.equal(response.status, 401)
    }
    assert.equal(response?.status, 429)
    assert.equal((await response.json()).code, 'RATE_LIMITED')
    assert.ok(Number(response.headers.get('retry-after')) > 0)
  })

  await t.test('staff callback consumes state once, sets both cookies and grants scoped progress writes', async sub => {
    const config = iamConfig()
    const client = iamClient(config)
    sub.mock.method(client, 'discover', async () => ({ authorization_endpoint: 'https://iam.example.test/authorize' }))
    sub.mock.method(client, 'exchange', async () => ({ access_token: 'fixture', expires_in: 3600 }))
    sub.mock.method(client, 'validate', async () => ({
      subject: 'subject', sessionId: randomUUID(), clientId: config.clientId, scopes: ['openid'],
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      user: { name: 'Staff', email: null, image: null }, upstreamIdentity: { provider: 'feishu', subject: 'open-1' },
    }))
    const start = await request('/auth/staff/iam/start?returnTo=/app/orders', {})
    const state = new URL(start.headers.get('location')!).searchParams.get('state')
    const tx = start.headers.get('set-cookie')!.split(';')[0]
    const callback = '/auth/staff/iam/callback?state=' + state + '&code=code'
    const authenticated = await request(callback, { cookie: tx, origin })
    assert.equal(authenticated.status, 302)
    assert.equal(authenticated.headers.get('location'), '/app/orders')
    assert.equal(authenticated.headers.get('access-control-allow-origin'), origin)
    const cookies = authenticated.headers.getSetCookie()
    assert.equal(cookies.length, 2)
    assert.match(cookies[0], /^d4u_staff_iam_tx=;.*Expires=/)
    assert.match(cookies[1], /^d4u_staff_iam_sid=.+;.*HttpOnly; Secure; SameSite=Lax/)
    assert.match((await request(callback, { cookie: tx })).headers.get('location')!, /iam_error=invalid_state/)
    const staff = { cookie: cookies[1].split(';')[0], origin }
    const payload = { items: [{ order_id: 'ord_test', next_amount_cents: 0 }], create_short_link: false, created_by: 'forged' }
    for (const path of ['/admin/order-progress', '/admin/order-progress-links']) {
      assert.equal((await request(path, {}, payload)).status, 401)
      assert.equal((await request(path, { ...staff, origin: 'https://wrong.test' }, payload)).status, 403)
      assert.equal((await request(path, staff, 'x'.repeat(16385))).status, 413)
      assert.equal((await request(path, staff, {})).status, 400)
      const denied = await request(path, staff, { amount_cents: '100' })
      assert.equal(denied.status, 403)
      assert.equal((await denied.json()).code, 'PROGRESS_PAYMENT_DISABLED')
      const result = await request(path, staff, payload)
      assert.equal(result.status, 201)
      assert.match((await result.json()).track_url, /^https:\/\/shop\.example\.test\/track\/pt_/)
    }
    assert.equal(locks(), 2)
    assert.equal(creators.length, 2)
    assert.match(creators[0], /^user_iam_/)
    assert.equal(creators[0], creators[1])
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{invoices}'")
    assert.equal((await request('/admin/order-progress', staff, payload)).status, 403)
  })

  await t.test('machine token, JSON and 16 KiB limits for internal progress writes', async () => {
    const path = '/internal/order-progress-links'
    const headers = { 'x-order-progress-token': 'local-secret' }
    const payload = { product_no: '#123', create_short_link: false }
    assert.equal((await request(path, {}, payload)).status, 401)
    assert.equal((await request(path, headers, 'x'.repeat(16385))).status, 413)
    assert.equal((await request(path + '?extra=1', headers, payload)).status, 400)
    const response = await request(path, headers, payload)
    assert.equal(response.status, 201)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(creators.at(-1), 'system:order_progress')
    assert.equal(activeSharedPoolCount(), 1)
  })

  await t.test('retained routes preserve bytes, disabling the coprocess returns all 44 endpoints to Express', async () => {
    async function passthrough(method: string, url: string) {
      const raw = method === 'GET' ? undefined : '{  "unchanged" : 1 }'
      const res = await request(url, {}, raw, method)
      assert.deepEqual(await res.json(), { express: true, method, url, raw: raw ?? '' }, url)
    }
    for (const [method, path] of retained) await passthrough(method, path + '?original=1')
    flags.FASTIFY_COPROCESS_ENABLED = 'false'
    for (const entry of STEP4B_FASTIFY_ROUTES) {
      for (const method of entry.methods) await passthrough(method, entry.pattern.replace(/:\w+/g, 'test'))
    }
  })
})
