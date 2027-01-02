import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, relative, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import express from 'express'
import { Pool } from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { GracefulShutdownServer } from '@medusajs/framework/utils'
import {
  activeSharedPoolCount,
  closePaymentPools as closePoolFromNeutral,
  closeSharedPools,
  database as databaseFromNeutral,
} from '../src/db/pool'
import {
  closePaymentPools as closePoolFromSecurity,
  database as databaseFromSecurity,
  sha256,
} from '../src/modules/payment-shared/security'
import {
  inFlightRequestCount,
  resetGracefulShutdownForTests,
  triggerGracefulShutdown,
} from '../src/lib/graceful-shutdown'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { iamConfig } from '../src/modules/staff-iam/config'
import { randomToken, seal } from '../src/modules/staff-iam/sessions'
import {
  SMS_CONSENT_COPY_VERSION,
  SMS_CONSENT_ERRORS,
  SMS_CONSENT_SUCCESS_WITHOUT_SMS,
  SMS_CONSENT_SUCCESS_WITH_SMS,
  guestFavoriteTokenHeader,
  type StaffAuditLog,
} from '../src/shared/contracts'
import { GET as expressContactChannelsGet } from '../src/api/store/contact-channels/route'
import { GET as expressTrackingConfigGet } from '../src/api/store/tracking/config/route'
import {
  createFastifyCoprocess,
  installFastifyCoprocess,
} from '../src/server/core/coprocess'
import {
  PUBLISHABLE_KEY_HEADER,
  createPublishableKeyValidator,
} from '../src/server/core/publishable-key'

const BACKEND_ROOT = resolve(__dirname, '..')
const SRC_ROOT = join(BACKEND_ROOT, 'src')

function collectTsFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full))
    } else if (entry.isFile() && /\.(?:ts|mts|cts)$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out.sort()
}

function extractImportSpecifiers(source: string): string[] {
  const specs: string[] = []
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      specs.push(match[1])
    }
  }
  return specs
}

function setEnv(t: TestContext, entries: Record<string, string | undefined>) {
  const previous: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(entries)) {
    previous[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

async function createStep2APgFixture(t: TestContext) {
  const pglite = new PGlite()
  t.after(async () => {
    await pglite.close()
  })

  await pglite.exec(`
    CREATE TABLE api_key (
      id text PRIMARY KEY,
      token text NOT NULL UNIQUE,
      type text NOT NULL,
      revoked_at timestamptz NULL,
      deleted_at timestamptz NULL
    );

    CREATE TABLE publishable_api_key_sales_channel (
      id text PRIMARY KEY,
      publishable_key_id text NOT NULL,
      sales_channel_id text NOT NULL,
      deleted_at timestamptz NULL
    );

    CREATE TABLE region (
      id text PRIMARY KEY,
      name text NOT NULL,
      currency_code text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz NULL
    );

    CREATE TABLE region_country (
      iso_2 text NOT NULL,
      display_name text NOT NULL,
      region_id text NOT NULL,
      deleted_at timestamptz NULL
    );

    CREATE TABLE sales_channel (
      id text PRIMARY KEY,
      is_disabled boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz NULL
    );

    CREATE TABLE d4u_content_record (
      id text PRIMARY KEY,
      key text NOT NULL,
      payload jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz NULL
    );

    CREATE TABLE d4u_story_placement (
      placement text PRIMARY KEY,
      live_version int NULL,
      live_items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      updated_by text NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_sms_consent_submission (
      id text PRIMARY KEY,
      first_name text NOT NULL,
      last_name text NOT NULL,
      phone text NULL,
      phone_normalized text NULL,
      email text NULL,
      sms_consent boolean NOT NULL,
      marketing_sms_consent boolean NULL,
      terms_accepted boolean NOT NULL,
      consent_copy_version text NOT NULL,
      consent_copy text NOT NULL,
      source_url text NULL,
      ip_address text NULL,
      user_agent text NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz NULL
    );

    CREATE TABLE d4u_guest_favorite_session (
      id text PRIMARY KEY,
      token_hash text NOT NULL UNIQUE,
      expires_at timestamptz NOT NULL,
      merged_at timestamptz NULL,
      revoked_at timestamptz NULL
    );

    CREATE TABLE d4u_guest_favorite_item (
      session_id text NOT NULL,
      product_id text NOT NULL,
      PRIMARY KEY (session_id, product_id)
    );

    CREATE TABLE d4u_tracking_channel_config (
      channel text PRIMARY KEY,
      public_config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      secret_config_enc text NULL,
      delivery_engine text NOT NULL DEFAULT 'direct',
      mode text NOT NULL DEFAULT 'disabled',
      test_event_code text NULL,
      version int NOT NULL DEFAULT 1,
      updated_by_open_id text NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_tracking_rule_state (
      id text PRIMARY KEY,
      live_version int NULL,
      live_rules_json jsonb NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE "user" (
      id text PRIMARY KEY,
      email text NOT NULL,
      deleted_at timestamptz NULL
    );

    CREATE TABLE d4u_staff_iam_binding (
      id text PRIMARY KEY,
      issuer text NOT NULL,
      subject text NULL,
      user_id text NOT NULL,
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      upstream_subject text NOT NULL,
      display_name text NULL,
      avatar_url text NULL,
      email text NULL,
      permission_version int NOT NULL DEFAULT 1,
      last_login_at timestamptz NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_staff_iam_session (
      id text PRIMARY KEY,
      session_token_hash text NOT NULL UNIQUE,
      issuer text NOT NULL,
      subject text NOT NULL,
      iam_session_id text NOT NULL,
      client_id text NOT NULL,
      user_id text NOT NULL,
      access_token_enc text NULL,
      refresh_token_enc text NULL,
      scopes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      applications jsonb NOT NULL DEFAULT '[]'::jsonb,
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz NULL,
      revoked_reason text NULL,
      last_seen_at timestamptz NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_staff_iam_revoked_session (
      issuer text NOT NULL,
      iam_session_id text NOT NULL,
      source text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (issuer, iam_session_id)
    );

    CREATE TABLE d4u_staff_directory_state (
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      revision text NOT NULL DEFAULT 'rev-1',
      directory_fresh boolean NOT NULL DEFAULT true,
      snapshot_at timestamptz NULL DEFAULT now(),
      last_synced_at timestamptz NULL DEFAULT now(),
      last_trusted_at timestamptz NULL DEFAULT now(),
      next_sync_at timestamptz NULL,
      manual_sync_after timestamptz NULL,
      failures int NOT NULL DEFAULT 0,
      last_error text NULL,
      PRIMARY KEY (upstream_provider, upstream_app_id)
    );

    CREATE TABLE d4u_staff_directory_department (
      id text NOT NULL,
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      name text NOT NULL,
      parent_id text NULL,
      direct_member_count int NOT NULL DEFAULT 0,
      total_member_count int NOT NULL DEFAULT 0,
      PRIMARY KEY (upstream_provider, upstream_app_id, id)
    );

    CREATE TABLE d4u_staff_directory_employee (
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      open_id text NOT NULL,
      name text NOT NULL,
      avatar_url text NULL,
      listed boolean NOT NULL DEFAULT true,
      departed boolean NOT NULL DEFAULT false,
      memberships_known boolean NOT NULL DEFAULT true,
      PRIMARY KEY (upstream_provider, upstream_app_id, open_id)
    );

    CREATE TABLE d4u_staff_directory_membership (
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      open_id text NOT NULL,
      department_id text NOT NULL,
      PRIMARY KEY (upstream_provider, upstream_app_id, open_id, department_id)
    );

    CREATE TABLE d4u_staff_role (
      id text PRIMARY KEY,
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      name text NOT NULL,
      description text NULL
    );

    CREATE TABLE d4u_staff_role_permission (
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      role_id text NOT NULL,
      permission_code text NOT NULL,
      PRIMARY KEY (upstream_provider, upstream_app_id, role_id, permission_code)
    );

    CREATE TABLE d4u_staff_role_subject (
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      role_id text NOT NULL,
      subject_type text NOT NULL,
      subject_id text NOT NULL,
      PRIMARY KEY (upstream_provider, upstream_app_id, role_id, subject_type, subject_id)
    );

    CREATE TABLE d4u_staff_direct_grant (
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      open_id text NOT NULL,
      is_super_admin boolean NOT NULL DEFAULT false,
      permissions text[] NOT NULL DEFAULT ARRAY[]::text[],
      PRIMARY KEY (upstream_provider, upstream_app_id, open_id)
    );

    CREATE TABLE d4u_staff_audit_log (
      id text PRIMARY KEY,
      request_id text NOT NULL,
      occurred_at timestamptz NOT NULL,
      actor_type text NOT NULL,
      actor_id text NULL,
      actor_open_id text NULL,
      actor_name text NULL,
      source_channel text NOT NULL,
      http_method text NOT NULL,
      route_template text NOT NULL,
      action text NOT NULL,
      resource_type text NULL,
      resource_id text NULL,
      status_code int NOT NULL,
      outcome text NOT NULL,
      cli_version text NULL,
      cli_command text NULL,
      ip_hash text NULL,
      user_agent text NULL,
      duration_ms int NOT NULL,
      safe_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb
    );

    CREATE TABLE d4u_order_progress_link (
      id text PRIMARY KEY,
      short_code text NULL,
      revoked_at timestamptz NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_order_progress_link_item (
      id text PRIMARY KEY,
      link_id text NOT NULL,
      payment_card_id text NULL
    );

    CREATE TABLE d4u_custom_payment_card (
      id text PRIMARY KEY,
      paid_at timestamptz NULL
    );

    CREATE TABLE d4u_order_progress_queue (
      order_id text PRIMARY KEY,
      status text NOT NULL DEFAULT 'pending',
      notified_at timestamptz NULL,
      latest_link_id text NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `)

  const queryFn = async (sqlOrConfig: any, params?: any[]) => {
    const sql = typeof sqlOrConfig === 'string' ? sqlOrConfig : sqlOrConfig.text
    const values = typeof sqlOrConfig === 'string' ? params : sqlOrConfig.values
    return pglite.query(sql, values)
  }

  t.mock.method(Pool.prototype, 'query', queryFn as any)
  t.mock.method(Pool.prototype, 'connect', (async () => ({
    query: queryFn,
    release: () => {},
  })) as any)

  return pglite
}

test('static architecture boundary guards: 0 @medusajs/* in server/*, store/admin isolation, and one-way woo-mobile boundary', () => {
  const serverFiles = collectTsFiles(join(SRC_ROOT, 'server'))
  const coreFiles = collectTsFiles(join(SRC_ROOT, 'server', 'core'))
  const storeFiles = collectTsFiles(join(SRC_ROOT, 'server', 'store'))
  const adminFiles = collectTsFiles(join(SRC_ROOT, 'server', 'admin'))

  assert.ok(coreFiles.length >= 5, 'Expected core server modules')
  assert.ok(storeFiles.length >= 1, 'Expected store server modules')
  assert.ok(adminFiles.length >= 1, 'Expected admin server modules')

  for (const file of serverFiles) {
    const content = readFileSync(file, 'utf8')
    const rel = relative(SRC_ROOT, file)
    const specifiers = extractImportSpecifiers(content)

    for (const spec of specifiers) {
      assert.equal(
        spec.startsWith('@medusajs/'),
        false,
        `Forbidden @medusajs/* import "${spec}" in ${rel}`,
      )
      if (!rel.startsWith('server/woo-compat/')) {
        assert.equal(
          spec.includes('compat/woo-mobile') || spec.includes('plugins/woo-compat'),
          false,
          `Forbidden woo-compat import "${spec}" in ${rel}`,
        )
      }
    }
    const codeWithoutComments = content
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
    assert.doesNotMatch(
      codeWithoutComments,
      /\.listen\s*\(/,
      `Fastify coprocess file ${rel} must never call .listen()`,
    )
  }

  for (const file of storeFiles) {
    const content = readFileSync(file, 'utf8')
    const rel = relative(SRC_ROOT, file)
    for (const spec of extractImportSpecifiers(content)) {
      assert.doesNotMatch(
        spec,
        /(?:^|\/)admin(?:\/|$)/,
        `Store module ${rel} must not import Admin module "${spec}"`,
      )
    }
  }

  for (const file of adminFiles) {
    const content = readFileSync(file, 'utf8')
    const rel = relative(SRC_ROOT, file)
    for (const spec of extractImportSpecifiers(content)) {
      assert.doesNotMatch(
        spec,
        /(?:^|\/)server\/store(?:\/|$)|^\.\.\/store(?:\/|$)/,
        `Admin module ${rel} must not import Store module "${spec}"`,
      )
    }
  }

  // Enforce one-way P0 Woo/CRM plugin boundary across server/**, modules/**, and lib/**.
  for (const dir of ['server', 'modules', 'lib']) {
    for (const file of collectTsFiles(join(SRC_ROOT, dir))) {
      const rel = relative(SRC_ROOT, file)
      if (/woo-mobile|woocommerce|server\/woo-compat\//i.test(rel)) continue
      const content = readFileSync(file, 'utf8')
      for (const spec of extractImportSpecifiers(content)) {
        assert.equal(
          spec.includes('compat/woo-mobile') || spec.includes('plugins/woo-compat'),
          false,
          `Core module ${rel} must not reverse-import Woo compat plugin ("${spec}")`,
        )
      }
    }
  }

  // Verify neutral pg.Pool re-export identity (zero duplicate pool implementations).
  assert.equal(databaseFromSecurity, databaseFromNeutral)
  assert.equal(closePoolFromSecurity, closePoolFromNeutral)

  // Verify all original Express fallback routes remain intact for Step 2A rollback.
  const requiredFallbacks = [
    'src/api/ready/route.ts',
    'src/api/store/contact-channels/route.ts',
    'src/api/store/shared-wishlist/[token]/route.ts',
    'src/api/store/stories/[placement]/route.ts',
    'src/api/store/sms-consent/route.ts',
    'src/api/store/catalog/context/route.ts',
    'src/api/store/tracking/config/route.ts',
    'src/api/store/guest-favorites/route.ts',
    'src/api/store/guest-favorites/session/route.ts',
    'src/api/admin/sms-consent-submissions/route.ts',
    'src/api/admin/staff/audit-logs/route.ts',
    'src/api/admin/short-links/route.ts',
    'src/api/admin/short-links/[namespace]/[code]/revoke/route.ts',
  ]
  for (const relPath of requiredFallbacks) {
    assert.equal(existsSync(join(BACKEND_ROOT, relPath)), true, `Fallback route missing: ${relPath}`)
  }
})

test('pure PG publishable-key validator handles missing, invalid, revoked, valid, and TTL cache expiry', async () => {
  let nowMs = 1_700_000_000_000
  let queryCount = 0
  const records = new Map<
    string,
    { id: string; token: string; revoked_at: string | null; sales_channel_ids: string[] }
  >([
    [
      'pk_valid',
      { id: 'apk_1', token: 'pk_valid', revoked_at: null, sales_channel_ids: ['sc_1', 'sc_2'] },
    ],
    [
      'pk_revoked',
      {
        id: 'apk_2',
        token: 'pk_revoked',
        revoked_at: new Date(nowMs - 1000).toISOString(),
        sales_channel_ids: ['sc_1'],
      },
    ],
    [
      'pk_future_revoke',
      {
        id: 'apk_3',
        token: 'pk_future_revoke',
        revoked_at: new Date(nowMs + 10_000).toISOString(),
        sales_channel_ids: ['sc_1'],
      },
    ],
  ])

  const validator = createPublishableKeyValidator({
    ttlMs: 60_000,
    now: () => nowMs,
    db: () => ({
      async query(_sql, params) {
        queryCount++
        const token = String(params?.[0] ?? '')
        const found = records.get(token)
        return { rows: found ? [found as any] : [] }
      },
    }),
  })

  // Missing header
  const missing = await validator.validate(undefined)
  assert.equal(missing.ok, false)
  assert.equal(missing.status, 400)
  assert.equal(missing.body.type, 'not_allowed')
  assert.match(missing.body.message, /x-publishable-api-key/)
  assert.equal(queryCount, 0)

  // Invalid key
  const unknown = await validator.validate('pk_does_not_exist')
  assert.equal(unknown.ok, false)
  assert.equal(unknown.status, 400)
  assert.equal(unknown.body.type, 'not_allowed')
  assert.equal(queryCount, 1)

  // Revoked key
  const revoked = await validator.validate('pk_revoked')
  assert.equal(revoked.ok, false)
  assert.equal(revoked.status, 400)
  assert.equal(revoked.body.type, 'not_allowed')
  assert.equal(queryCount, 2)

  // Valid key: first call hits PG, second call hits TTL cache
  const valid1 = await validator.validate('pk_valid')
  assert.deepEqual(valid1, {
    ok: true,
    context: { key: 'pk_valid', sales_channel_ids: ['sc_1', 'sc_2'] },
  })
  assert.equal(queryCount, 3)

  nowMs += 30_000
  const valid2 = await validator.validate('pk_valid')
  assert.deepEqual(valid2, {
    ok: true,
    context: { key: 'pk_valid', sales_channel_ids: ['sc_1', 'sc_2'] },
  })
  assert.equal(queryCount, 3, 'Expected cache hit within 60s TTL')

  // After TTL expires, re-queries DB
  nowMs += 31_000
  const valid3 = await validator.validate('pk_valid')
  assert.equal(valid3.ok, true)
  assert.equal(queryCount, 4, 'Expected DB re-query after TTL expiry')

  // Future revoked_at cached entry is rejected immediately once clock passes revoked_at
  const futureRevokeStart = nowMs
  records.set('pk_future_revoke', {
    id: 'apk_3',
    token: 'pk_future_revoke',
    revoked_at: new Date(futureRevokeStart + 5_000).toISOString(),
    sales_channel_ids: ['sc_1'],
  })
  const beforeRevoke = await validator.validate('pk_future_revoke')
  assert.equal(beforeRevoke.ok, true)
  const queriesAfterCache = queryCount
  nowMs = futureRevokeStart + 5_000
  const afterRevoke = await validator.validate('pk_future_revoke')
  assert.equal(afterRevoke.ok, false)
  assert.equal(afterRevoke.status, 400)
  assert.equal(queryCount, queriesAfterCache, 'Expected cached future revocation check without extra query')
})

test('real http.Server + GracefulShutdownServer coprocess: parity, trailing slash, CORS, rawBody passthrough, kill switch, security guards, and SIGTERM drain', async t => {
  resetGracefulShutdownForTests()
  await closeSharedPools()
  t.after(async () => {
    resetGracefulShutdownForTests()
    await closeSharedPools()
  })

  const pglite = await createStep2APgFixture(t)
  const dbUrl = 'postgres://step2a-fastify-coprocess-test/db'

  // Seed PG data for Store & Admin routes.
  const shareUuid = '11111111-2222-3333-4444-555555555555'
  const expiredUuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  await pglite.exec(`
    INSERT INTO sales_channel(id, is_disabled) VALUES ('sc_main', false);
    INSERT INTO region(id, name, currency_code) VALUES ('reg_us', 'United States', 'usd');
    INSERT INTO region_country(iso_2, display_name, region_id) VALUES ('us', 'United States', 'reg_us');

    INSERT INTO api_key(id, token, type, revoked_at) VALUES
      ('apk_ok', 'pk_live_valid', 'publishable', NULL),
      ('apk_no_sc', 'pk_live_no_sc', 'publishable', NULL),
      ('apk_rev', 'pk_live_revoked', 'publishable', now() - interval '1 minute');
    INSERT INTO publishable_api_key_sales_channel(id, publishable_key_id, sales_channel_id)
      VALUES ('pksc_1', 'apk_ok', 'sc_main');

    INSERT INTO d4u_content_record(id, key, payload) VALUES
      ('cr_share_ok', 'share:${shareUuid}', '{"ids":["prod_1","prod_2"],"expires_at":4102444800000}'::jsonb),
      ('cr_share_exp', 'share:${expiredUuid}', '{"ids":["prod_old"],"expires_at":1000}'::jsonb);

    INSERT INTO d4u_story_placement(placement, live_version, live_items_json) VALUES
      ('homepage', 3, '[]'::jsonb);

    INSERT INTO d4u_staff_audit_log(
      id, request_id, occurred_at, actor_type, actor_id, actor_open_id, actor_name,
      source_channel, http_method, route_template, action, resource_type, resource_id,
      status_code, outcome, duration_ms, safe_summary_json
    ) VALUES (
      'audit_seed_1', 'req_seed_1', now(), 'staff', 'user_super', 'open_super', 'Super Admin',
      'admin_web', 'POST', '/admin/short-links', 'POST /admin/short-links', 'short-links', NULL,
      201, 'success', 12, '{"body_keys":["target_url"],"query_keys":[]}'::jsonb
    );

    INSERT INTO d4u_order_progress_link(id, short_code, revoked_at) VALUES
      ('opl_1', 'abc12345', NULL);
  `)

  // Start a mock shortlink upstream service for /admin/short-links tests.
  const shortlinkCalls: Array<{ method: string; url: string; body: string }> = []
  const shortlinkServer = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      shortlinkCalls.push({ method: req.method ?? '', url: req.url ?? '', body })
      res.setHeader('content-type', 'application/json')
      if (req.method === 'GET') {
        res.end(JSON.stringify({ links: [{ code: 'abc12345', namespace: 'p' }], total: 1 }))
        return
      }
      if (req.url?.endsWith('/revoke')) {
        res.end(JSON.stringify({ revoked: true, code: 'abc12345', namespace: 'p' }))
        return
      }
      res.end(JSON.stringify({ code: 'newcode1', namespace: 'g', short_url: 'https://365d4u.com/g/newcode1' }))
    })
  })
  shortlinkServer.listen(0, '127.0.0.1')
  await once(shortlinkServer, 'listening')
  t.after(() => {
    shortlinkServer.closeAllConnections()
    shortlinkServer.close()
  })
  const shortlinkPort = (shortlinkServer.address() as AddressInfo).port

  const secretKey = randomToken()
  const cookieSecret = randomToken()
  const jwtSecret = randomToken()

  setEnv(t, {
    DATABASE_URL: dbUrl,
    FASTIFY_COPROCESS_ENABLED: 'true',
    STORE_CORS: 'https://shop.365d4u.com',
    ADMIN_CORS: 'https://admin.365d4u.com',
    CRM_INTEGRATION_ENABLED: 'true',
    CRM_INTEGRATION_SECRET: 'crm-secret-step2a-test',
    SHORTLINK_API_URL: `http://127.0.0.1:${shortlinkPort}`,
    SHORTLINK_API_TOKEN: 'shortlink-token-step2a',
    STAFF_IAM_ENABLED: 'true',
    STAFF_ACCESS_ENABLED: 'true',
    STAFF_CONSOLE_ORIGIN: '',
    STAFF_CONSOLE_BASE_PATH: '',
    STAFF_IAM_UPSTREAM_APP_ID: 'app-step2a',
    IAM_ISSUER: 'https://iam.365d4u.test',
    IAM_CLIENT_ID: 'client-step2a',
    IAM_CLIENT_SECRET: randomToken(),
    IAM_SCOPES: 'openid profile',
    IAM_RESOURCE: 'https://api.365d4u.test/resource',
    IAM_INTERNAL_RESOURCE: 'https://api.365d4u.test/internal',
    IAM_REDIRECT_URI: 'https://api.365d4u.test/auth/staff/iam/callback',
    STAFF_IAM_TOKEN_ENCRYPTION_KEY: secretKey,
    JWT_SECRET: jwtSecret,
    COOKIE_SECRET: cookieSecret,
  })

  // Seed two IAM staff accounts: one super_admin, one limited user (orders only, no short-links write/audit-logs/sms-consent).
  const cfg = iamConfig()
  const superSid = randomToken()
  const limitedSid = randomToken()

  await pglite.exec(`
    INSERT INTO "user"(id, email) VALUES
      ('user_super', 'super@365d4u.test'),
      ('user_limited', 'limited@365d4u.test');

    INSERT INTO d4u_staff_directory_state(upstream_provider, upstream_app_id, revision, directory_fresh, last_synced_at, last_trusted_at)
      VALUES ('feishu', 'app-step2a', 'rev-1', true, now(), now());

    INSERT INTO d4u_staff_directory_employee(upstream_provider, upstream_app_id, open_id, name, listed, departed, memberships_known) VALUES
      ('feishu', 'app-step2a', 'open_super', 'Super Admin', true, false, true),
      ('feishu', 'app-step2a', 'open_limited', 'Limited Staff', true, false, true);

    INSERT INTO d4u_staff_direct_grant(upstream_provider, upstream_app_id, open_id, is_super_admin, permissions) VALUES
      ('feishu', 'app-step2a', 'open_super', true, ARRAY[]::text[]),
      ('feishu', 'app-step2a', 'open_limited', false, ARRAY['reviews']::text[]);

    INSERT INTO d4u_staff_iam_binding(id, issuer, subject, user_id, upstream_provider, upstream_app_id, upstream_subject, display_name) VALUES
      ('bind_super', '${cfg.issuer}', 'sub_super', 'user_super', 'feishu', 'app-step2a', 'open_super', 'Super Admin'),
      ('bind_limited', '${cfg.issuer}', 'sub_limited', 'user_limited', 'feishu', 'app-step2a', 'open_limited', 'Limited Staff');
  `)

  await pglite.query(
    `INSERT INTO d4u_staff_iam_session(
      id, session_token_hash, issuer, subject, iam_session_id, client_id, user_id, access_token_enc, scopes_json, expires_at
    ) VALUES
      ('sess_super', $1, $2, 'sub_super', 'iam_super', $3, 'user_super', $4, '[]'::jsonb, now() + interval '1 hour'),
      ('sess_limited', $5, $2, 'sub_limited', 'iam_limited', $3, 'user_limited', $6, '[]'::jsonb, now() + interval '1 hour')`,
    [
      sha256(superSid),
      cfg.issuer,
      cfg.clientId,
      seal(cfg.key, 'session:sess_super', 'user_super'),
      sha256(limitedSid),
      seal(cfg.key, 'session:sess_limited', 'user_limited'),
    ],
  )

  // Capture staffAudit queue entries.
  const auditLogs: StaffAuditLog[] = []
  t.mock.method(auditQueue, 'add', (row: StaffAuditLog) => {
    auditLogs.push(row)
  })

  // Track which requests were handled by Fastify vs Express.
  const fastifyHandled: Array<{ method: string; url: string; route: string }> = []
  const expressReceived: Array<{
    method: string
    originalUrl: string
    url: string
    xff: string | string[] | undefined
    rawBodyHex: string
    rawBodyText: string
  }> = []

  let readyShouldFail = false
  let readyDelayMs = 0

  // Install coprocess via the exact `http.createServer` hook used by Medusa `start.js` (`once: true`).
  const originalCreateServer = http.createServer
  const installed = installFastifyCoprocess({
    force: true,
    once: true,
    registerShutdown: true,
    system: {
      preflight: async () => {
        if (readyDelayMs > 0) {
          await new Promise(r => setTimeout(r, readyDelayMs))
        }
        if (readyShouldFail) throw new Error('preflight-failed')
      },
    },
    onHandled: info => {
      fastifyHandled.push(info)
    },
  })
  assert.ok(installed, 'Expected installFastifyCoprocess to return an active installation')
  t.after(async () => {
    await installed.close()
  })

  // Build underlying Express app simulating Medusa's Express stack (reads raw request bytes).
  const expressApp = express()
  expressApp.use((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      expressReceived.push({
        method: req.method,
        originalUrl: req.originalUrl,
        url: req.url,
        xff: req.headers['x-forwarded-for'],
        rawBodyHex: raw.toString('hex'),
        rawBodyText: raw.toString('utf8'),
      })
      res.status(200).json({
        handled_by: 'express',
        method: req.method,
        originalUrl: req.originalUrl,
        xff: req.headers['x-forwarded-for'] ?? null,
        raw_length: raw.length,
        raw_hex: raw.toString('hex'),
      })
    })
  })

  // Replicate Medusa `start.js`: `http.createServer(listener)` -> `GracefulShutdownServer.create(http_.listen(...))`
  const rawServer = http.createServer((req, res) => {
    expressApp(req, res)
  })
  // Because `once: true`, `http.createServer` must already be restored!
  assert.equal(http.createServer, originalCreateServer, 'http.createServer must restore after once capture')

  const server = GracefulShutdownServer.create(rawServer.listen(0, '127.0.0.1'))
  await once(rawServer, 'listening')
  t.after(async () => {
    await server.shutdown(500).catch(() => {})
  })
  await installed.coprocess.prepare()

  const base = `http://127.0.0.1:${(rawServer.address() as AddressInfo).port}`

  // --- 1. System route: GET /ready (200 & 503) ---
  {
    const res = await fetch(`${base}/ready`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'private, no-store')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.deepEqual(await res.json(), { ready: true })
    assert.equal(expressReceived.length, 0)
    assert.equal(fastifyHandled.at(-1)?.route, '/ready')

    readyShouldFail = true
    const failRes = await fetch(`${base}/ready`)
    readyShouldFail = false
    assert.equal(failRes.status, 503)
    assert.deepEqual(await failRes.json(), { ready: false })
  }

  // --- 2. Store publishable key guard (missing / invalid / revoked) ---
  {
    const missingRes = await fetch(`${base}/store/contact-channels`)
    assert.equal(missingRes.status, 400)
    const missingBody = (await missingRes.json()) as { type: string; message: string }
    assert.equal(missingBody.type, 'not_allowed')
    assert.match(missingBody.message, /x-publishable-api-key/)

    const badRes = await fetch(`${base}/store/contact-channels`, {
      headers: { [PUBLISHABLE_KEY_HEADER]: 'pk_wrong' },
    })
    assert.equal(badRes.status, 400)
    assert.equal((await badRes.json() as any).type, 'not_allowed')

    const revokedRes = await fetch(`${base}/store/contact-channels`, {
      headers: { [PUBLISHABLE_KEY_HEADER]: 'pk_live_revoked' },
    })
    assert.equal(revokedRes.status, 400)
    assert.equal((await revokedRes.json() as any).type, 'not_allowed')
    assert.equal(expressReceived.length, 0)
  }

  // --- 3. Differential parity: GET /store/contact-channels (and trailing slash) ---
  {
    const headers: Record<string, string> = {}
    let expressBody: unknown
    await expressContactChannelsGet({} as any, {
      setHeader(k: string, v: string) {
        headers[k.toLowerCase()] = v
      },
      json(body: unknown) {
        expressBody = body
        return this
      },
    } as any)

    const fastifyRes = await fetch(`${base}/store/contact-channels/`, {
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid',
        origin: 'https://shop.365d4u.com',
      },
    })
    assert.equal(fastifyRes.status, 200)
    assert.equal(fastifyRes.headers.get('cache-control'), headers['cache-control'])
    assert.equal(fastifyRes.headers.get('access-control-allow-origin'), 'https://shop.365d4u.com')
    assert.equal(fastifyRes.headers.get('access-control-allow-credentials'), 'true')
    assert.deepEqual(await fastifyRes.json(), expressBody)
    assert.equal(expressReceived.length, 0)
  }

  // --- 4. Store CORS OPTIONS preflight (matched method -> 204; unregistered method -> passthrough) ---
  {
    const preflight = await fetch(`${base}/store/contact-channels`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://shop.365d4u.com',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'x-publishable-api-key, content-type',
      },
    })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://shop.365d4u.com')
    assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true')
    assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /GET/)
    assert.equal(
      preflight.headers.get('access-control-allow-headers'),
      'x-publishable-api-key, content-type',
    )
    assert.equal(expressReceived.length, 0)

    // Unregistered method on a Fastify path must pass through to Express.
    const delRes = await fetch(`${base}/store/contact-channels`, { method: 'DELETE' })
    assert.equal(delRes.status, 200)
    assert.equal((await delRes.json() as any).handled_by, 'express')
    assert.equal(expressReceived.length, 1)
  }

  // --- 5. Store routes: shared-wishlist, stories, catalog/context, tracking/config, sms-consent, guest-favorites ---
  {
    // shared-wishlist valid / expired / invalid UUID
    const wOk = await fetch(`${base}/store/shared-wishlist/${shareUuid}`, {
      headers: { [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid' },
    })
    assert.equal(wOk.status, 200)
    assert.deepEqual(await wOk.json(), { ids: ['prod_1', 'prod_2'] })

    const wExp = await fetch(`${base}/store/shared-wishlist/${expiredUuid}`, {
      headers: { [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid' },
    })
    assert.equal(wExp.status, 404)
    assert.deepEqual(await wExp.json(), { message: 'This share link has expired' })

    const wBad = await fetch(`${base}/store/shared-wishlist/not-a-uuid`, {
      headers: { [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid' },
    })
    assert.equal(wBad.status, 404)
    assert.deepEqual(await wBad.json(), { message: 'Share link not found' })

    // stories/:placement valid & unknown
    const sOk = await fetch(`${base}/store/stories/homepage`, {
      headers: { [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid' },
    })
    assert.equal(sOk.status, 200)
    const sBody = (await sOk.json()) as any
    assert.equal(sBody.placement, 'homepage')
    assert.equal(sBody.status, 'published')
    assert.equal(sBody.version, 3)

    const sBad = await fetch(`${base}/store/stories/does-not-exist`, {
      headers: { [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid' },
    })
    assert.equal(sBad.status, 404)
    assert.deepEqual(await sBad.json(), { code: 'UNKNOWN_PLACEMENT' })

    // catalog/context valid & missing sales channel
    const cOk = await fetch(`${base}/store/catalog/context`, {
      headers: { [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid' },
    })
    assert.equal(cOk.status, 200)
    const cBody = (await cOk.json()) as any
    assert.equal(cBody.region.id, 'reg_us')
    assert.deepEqual(cBody.sales_channel_ids, ['sc_main'])
    assert.equal(cBody.default_sales_channel_id, 'sc_main')

    const cNoSc = await fetch(`${base}/store/catalog/context`, {
      headers: { [PUBLISHABLE_KEY_HEADER]: 'pk_live_no_sc' },
    })
    assert.equal(cNoSc.status, 403)
    assert.deepEqual(await cNoSc.json(), { code: 'SALES_CHANNEL_REQUIRED' })

    // tracking/config differential parity with Express handler
    let expTrackingCc = ''
    let expTrackingBody: unknown
    await expressTrackingConfigGet({} as any, {
      setHeader(k: string, v: string) {
        if (k.toLowerCase() === 'cache-control') expTrackingCc = v
      },
      json(body: unknown) {
        expTrackingBody = body
        return this
      },
    } as any)
    const tOk = await fetch(`${base}/store/tracking/config`, {
      headers: { [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid' },
    })
    assert.equal(tOk.status, 200)
    assert.equal(tOk.headers.get('cache-control'), expTrackingCc)
    assert.deepEqual(await tOk.json(), expTrackingBody)

    // Restricted store fields guard
    const badFields = await fetch(`${base}/store/contact-channels?fields=d4u_custom_order`, {
      headers: { [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid' },
    })
    assert.equal(badFields.status, 400)
    assert.deepEqual(await badFields.json(), { code: 'INVALID_FIELDS', message: 'Unsupported Store fields' })

    // POST /store/sms-consent: valid, honeypot, malformed JSON (redacted), >8kb (413)
    const smsOk = await fetch(`${base}/store/sms-consent`, {
      method: 'POST',
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        first_name: 'Alice',
        last_name: 'Wong',
        phone: '+1 415 234 5678',
        email: 'alice@example.test',
        sms_consent: true,
        terms_accepted: true,
      }),
    })
    assert.equal(smsOk.status, 201)
    assert.equal(smsOk.headers.get('cache-control'), 'no-store')
    assert.equal(smsOk.headers.get('referrer-policy'), 'no-referrer')
    const smsOkBody = (await smsOk.json()) as any
    assert.equal(smsOkBody.ok, true)
    assert.match(smsOkBody.id, /^smsconsent_/)
    assert.equal(smsOkBody.sms_consent, true)
    assert.equal(smsOkBody.consent_copy_version, SMS_CONSENT_COPY_VERSION)
    assert.equal(smsOkBody.message, SMS_CONSENT_SUCCESS_WITH_SMS)

    const smsHoneypot = await fetch(`${base}/store/sms-consent`, {
      method: 'POST',
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ company: 'bot-inc' }),
    })
    assert.equal(smsHoneypot.status, 201)
    assert.deepEqual(await smsHoneypot.json(), {
      ok: true,
      id: null,
      sms_consent: false,
      consent_copy_version: SMS_CONSENT_COPY_VERSION,
      message: SMS_CONSENT_SUCCESS_WITHOUT_SMS,
    })

    const smsMalformed = await fetch(`${base}/store/sms-consent`, {
      method: 'POST',
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid',
        'content-type': 'application/json',
      },
      body: '{"secret_pii":"do-not-echo"',
    })
    assert.equal(smsMalformed.status, 400)
    const smsMalformedBody = (await smsMalformed.json()) as any
    assert.deepEqual(smsMalformedBody, { code: 'INVALID_BODY', message: SMS_CONSENT_ERRORS.INVALID_BODY })
    assert.doesNotMatch(JSON.stringify(smsMalformedBody), /secret_pii/)

    const smsTooLarge = await fetch(`${base}/store/sms-consent`, {
      method: 'POST',
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ first_name: 'A'.repeat(9000) }),
    })
    assert.equal(smsTooLarge.status, 413)
    assert.deepEqual(await smsTooLarge.json(), {
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request body exceeds 8 KiB limit.',
    })

    // Guest favorites session issue + list + Origin forbidden guard
    const favOriginDenied = await fetch(`${base}/store/guest-favorites/session`, {
      method: 'POST',
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid',
        origin: 'https://shop.365d4u.com',
      },
    })
    assert.equal(favOriginDenied.status, 403)
    assert.deepEqual(await favOriginDenied.json(), { code: 'FORBIDDEN' })

    const favIssue = await fetch(`${base}/store/guest-favorites/session`, {
      method: 'POST',
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid',
        'content-type': 'application/json',
      },
      body: '{}',
    })
    assert.equal(favIssue.status, 201)
    assert.equal(favIssue.headers.get('cache-control'), 'private, no-store')
    assert.equal(favIssue.headers.get('pragma'), 'no-cache')
    const favSession = (await favIssue.json()) as { token: string; expires_at: string }
    assert.match(favSession.token, /^[a-f0-9]{64}$/)

    const favList = await fetch(`${base}/store/guest-favorites`, {
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid',
        [guestFavoriteTokenHeader]: favSession.token,
      },
    })
    assert.equal(favList.status, 200)
    const favListBody = (await favList.json()) as { product_ids: string[]; expires_at: string }
    assert.deepEqual(favListBody.product_ids, [])
  }

  // --- 6. Root CRM guard blocks X-D4U-Integration-Key on Fastify /admin/* and /store/* ---
  {
    const crmAdmin = await fetch(`${base}/admin/short-links`, {
      headers: { 'x-d4u-integration-key': 'crm-secret-step2a-test' },
    })
    assert.equal(crmAdmin.status, 403)
    assert.equal((await crmAdmin.json() as any).code, 'CRM_SCOPE_FORBIDDEN')

    const crmStore = await fetch(`${base}/store/contact-channels`, {
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_valid',
        'x-d4u-integration-key': 'crm-secret-step2a-test',
      },
    })
    assert.equal(crmStore.status, 403)
    assert.equal((await crmStore.json() as any).code, 'CRM_SCOPE_FORBIDDEN')

    const crmAudit = await fetch(`${base}/admin/staff/audit-logs`, {
      headers: { 'x-d4u-integration-key': 'crm-secret-step2a-test' },
    })
    assert.equal(crmAudit.status, 403)
  }

  // --- 7. Admin IAM + RBAC + staffAudit on all 3 Admin route groups ---
  {
    // Unauthenticated -> 401
    for (const url of [
      '/admin/sms-consent-submissions',
      '/admin/staff/audit-logs',
      '/admin/short-links',
    ]) {
      const res = await fetch(`${base}${url}`)
      assert.equal(res.status, 401, `Expected 401 unauthenticated for ${url}`)
    }

    // Invalid IAM SID cookie -> 401 + Set-Cookie clears d4u_staff_iam_sid
    const invalidSidRes = await fetch(`${base}/admin/short-links`, {
      headers: { cookie: 'd4u_staff_iam_sid=bogus-invalid-session' },
    })
    assert.equal(invalidSidRes.status, 401)
    assert.match(invalidSidRes.headers.get('set-cookie') ?? '', /d4u_staff_iam_sid=/)

    // Authenticated limited user without permission -> 403
    const limitedCookie = `d4u_staff_iam_sid=${limitedSid}`
    for (const url of [
      '/admin/sms-consent-submissions',
      '/admin/staff/audit-logs',
      '/admin/short-links',
    ]) {
      const res = await fetch(`${base}${url}`, { headers: { cookie: limitedCookie } })
      assert.equal(res.status, 403, `Expected 403 forbidden for limited user on ${url}`)
    }
    assert.ok(
      auditLogs.some(r => r.route_template === '/admin/short-links' && r.status_code === 403 && r.outcome === 'denied'),
      'Expected staffAudit to record denied /admin/short-links access',
    )

    // Super admin IAM session succeeds on all Admin routes & triggers staffAudit
    const superCookie = `d4u_staff_iam_sid=${superSid}`

    const smsAdminRes = await fetch(`${base}/admin/sms-consent-submissions?q=alice`, {
      headers: { cookie: superCookie },
    })
    assert.equal(smsAdminRes.status, 200)
    assert.equal(smsAdminRes.headers.get('cache-control'), 'no-store')
    assert.equal(smsAdminRes.headers.get('referrer-policy'), 'no-referrer')
    const smsAdminBody = (await smsAdminRes.json()) as any
    assert.equal(smsAdminBody.count, 1)
    assert.equal(smsAdminBody.submissions[0].email, 'alice@example.test')

    // Audit-logs rejects Authorization header with 403 even with valid cookie
    const auditWithAuthHeader = await fetch(`${base}/admin/staff/audit-logs`, {
      headers: { cookie: superCookie, authorization: 'Bearer something' },
    })
    assert.equal(auditWithAuthHeader.status, 403)

    const auditRes = await fetch(`${base}/admin/staff/audit-logs?limit=10`, {
      headers: { cookie: superCookie },
    })
    assert.equal(auditRes.status, 200)
    assert.equal(auditRes.headers.get('cache-control'), 'private, no-store')
    const auditBody = (await auditRes.json()) as any
    assert.equal(auditBody.count, 1)
    assert.equal(auditBody.logs[0].id, 'audit_seed_1')

    // GET /admin/short-links
    const shortListRes = await fetch(`${base}/admin/short-links?namespace=p`, {
      headers: { cookie: superCookie },
    })
    assert.equal(shortListRes.status, 200)
    assert.equal(shortListRes.headers.get('cache-control'), 'private, no-store')
    assert.deepEqual(await shortListRes.json(), {
      links: [{ code: 'abc12345', namespace: 'p' }],
      total: 1,
    })

    // POST /admin/short-links (same-origin header required by IAM write check)
    const auditCountBeforePost = auditLogs.length
    const shortCreateRes = await fetch(`${base}/admin/short-links`, {
      method: 'POST',
      headers: {
        cookie: superCookie,
        origin: 'https://api.365d4u.test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ namespace: 'g', target_url: 'https://365d4u.com/products/ring', title: 'Ring Promo' }),
    })
    assert.equal(shortCreateRes.status, 201)
    const createdShort = (await shortCreateRes.json()) as any
    assert.equal(createdShort.code, 'newcode1')
    assert.ok(auditLogs.length > auditCountBeforePost, 'Expected staffAudit log for POST /admin/short-links')
    const createAudit = auditLogs.at(-1)!
    assert.equal(createAudit.http_method, 'POST')
    assert.equal(createAudit.route_template, '/admin/short-links')
    assert.equal(createAudit.actor_id, 'user_super')
    assert.equal(createAudit.status_code, 201)
    assert.equal(createAudit.outcome, 'success')
    assert.deepEqual(createAudit.safe_summary_json.body_keys, ['title'])

    // POST /admin/short-links/:namespace/:code/revoke (executes real PG tx + upstream revoke)
    const revokeRes = await fetch(`${base}/admin/short-links/p/abc12345/revoke`, {
      method: 'POST',
      headers: {
        cookie: superCookie,
        origin: 'https://api.365d4u.test',
        'content-type': 'application/json',
      },
      body: '{}',
    })
    assert.equal(revokeRes.status, 200)
    const revokedRow = await pglite.query<{ revoked_at: Date | null }>(
      `SELECT revoked_at FROM d4u_order_progress_link WHERE short_code = 'abc12345'`,
    )
    assert.ok(revokedRow.rows[0]?.revoked_at, 'Expected PG transaction to revoke order progress link')
    assert.ok(shortlinkCalls.some(c => c.url.endsWith('/p/abc12345/revoke')))
  }

  // --- 8. Unregistered routes pass 100% untouched (rawBody bytes, originalUrl, single-hop x-forwarded-for) ---
  {
    const rawWebhookPayload = Buffer.from([0x00, 0xff, 0x7b, 0x22, 0x73, 0x69, 0x67, 0x22, 0x3a, 0x31, 0x7d, 0xfe])
    const webhookRes = await fetch(`${base}/webhooks/oceanpayment?raw=1`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: rawWebhookPayload,
    })
    assert.equal(webhookRes.status, 200)
    const webhookJson = (await webhookRes.json()) as any
    assert.equal(webhookJson.handled_by, 'express')
    assert.equal(webhookJson.originalUrl, '/webhooks/oceanpayment?raw=1')
    assert.equal(webhookJson.raw_hex, rawWebhookPayload.toString('hex'))

    // P0 Woo/CRM order creation route with single-hop x-forwarded-for
    const wooBody = 'order_key=wc_order_test&amount=199.00'
    const wooCreateRes = await fetch(`${base}/wp-json/cus365d/v1/auto_create_order?source=crm`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-forwarded-for': '203.0.113.42',
      },
      body: wooBody,
    })
    assert.equal(wooCreateRes.status, 200)
    const wooCreateJson = (await wooCreateRes.json()) as any
    assert.equal(wooCreateJson.handled_by, 'express')
    assert.equal(wooCreateJson.originalUrl, '/wp-json/cus365d/v1/auto_create_order?source=crm')
    assert.equal(wooCreateJson.xff, '203.0.113.42')
    assert.equal(expressReceived.at(-1)?.rawBodyText, wooBody)

    // P0 Woo Mobile App order create route (retained on Express in Step 3E) with trailing slash
    const wooOrdersRes = await fetch(`${base}/wp-json/wc/v3/orders/?source=mobile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.7' },
      body: JSON.stringify({ status: 'auto-draft' }),
    })
    assert.equal(wooOrdersRes.status, 200)
    const wooOrdersJson = (await wooOrdersRes.json()) as any
    assert.equal(wooOrdersJson.handled_by, 'express')
    assert.equal(wooOrdersJson.originalUrl, '/wp-json/wc/v3/orders/?source=mobile')
    assert.equal(wooOrdersJson.xff, '198.51.100.7')
  }

  // --- 9. Kill switch FASTIFY_COPROCESS_ENABLED=false falls back 100% to Express ---
  {
    const fastifyBefore = fastifyHandled.length
    process.env.FASTIFY_COPROCESS_ENABLED = 'false'
    const fallbackReady = await fetch(`${base}/ready`)
    assert.equal(fallbackReady.status, 200)
    assert.equal((await fallbackReady.json() as any).handled_by, 'express')

    const fallbackStore = await fetch(`${base}/store/contact-channels`)
    assert.equal(fallbackStore.status, 200)
    assert.equal((await fallbackStore.json() as any).handled_by, 'express')

    assert.equal(fastifyHandled.length, fastifyBefore, 'Fastify must not handle requests when disabled')
    process.env.FASTIFY_COPROCESS_ENABLED = 'true'
  }

  // --- 10. Single shared pg.Pool guarantee (total pools === 1) ---
  {
    const poolA = databaseFromNeutral(dbUrl)
    const poolB = databaseFromSecurity(dbUrl)
    assert.equal(poolA, poolB)
    assert.equal(activeSharedPoolCount(), 1, 'Expected exactly 1 shared pg.Pool across Fastify and payment-shared')
  }

  // --- 11. Graceful SIGTERM drain waits for in-flight Fastify request and exits 0 ---
  {
    readyDelayMs = 250
    const inFlightFetch = fetch(`${base}/ready`)

    // Wait until Fastify request is registered as in-flight.
    const deadline = Date.now() + 2000
    while (inFlightRequestCount() === 0 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 10))
    }
    assert.equal(inFlightRequestCount(), 1, 'Expected slow Fastify request to be tracked as in-flight')

    let exitCode: number | undefined
    const shutdownPromise = triggerGracefulShutdown('SIGTERM', {
      drainTimeoutMs: 2000,
      hookTimeoutMs: 2000,
      hardTimeoutMs: 4000,
      exitOnComplete: true,
      exit: code => {
        exitCode = code
      },
    })

    const response = await inFlightFetch
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ready: true })

    const summary = await shutdownPromise
    assert.equal(summary.drainedInFlightCount, 1)
    assert.equal(summary.remainingInFlightCount, 0)
    assert.equal(summary.drainTimedOut, false)
    assert.equal(exitCode, 0)
    assert.ok(
      summary.results.some(r => r.name === 'fastify-server' && r.status === 'fulfilled'),
      'Expected fastify-server shutdown hook to run and succeed',
    )
    assert.ok(
      summary.results.some(r => r.name === 'payment-shared-pg-pools' && r.status === 'fulfilled'),
      'Expected shared pg.Pool shutdown hook to run and succeed',
    )
    assert.equal(activeSharedPoolCount(), 0)
  }
})

test('attachToServer wraps an existing http.Server cleanly and uninstall restores original listeners', async t => {
  const coprocess = createFastifyCoprocess({
    registerShutdown: false,
    system: { preflight: async () => {} },
  })
  await coprocess.prepare()
  t.after(async () => {
    await coprocess.close()
  })

  let expressHits = 0
  const server = http.createServer((_req, res) => {
    expressHits++
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ source: 'express' }))
  })
  const uninstall = coprocess.attachToServer(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })

  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const r1 = await fetch(`${base}/ready`)
  assert.equal(r1.status, 200)
  assert.deepEqual(await r1.json(), { ready: true })
  assert.equal(expressHits, 0)

  uninstall()
  const r2 = await fetch(`${base}/ready`)
  assert.equal(r2.status, 200)
  assert.deepEqual(await r2.json(), { source: 'express' })
  assert.equal(expressHits, 1)
})
