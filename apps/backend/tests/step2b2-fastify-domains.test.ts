import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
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
import { closeSharedPools } from '../src/db/pool'
import { resetGracefulShutdownForTests } from '../src/lib/graceful-shutdown'
import { nonceStore } from '../src/lib/marketing-hub/auth'
import { sha256 } from '../src/modules/payment-shared/security'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { cliBearer } from '../src/modules/staff-iam/cli'
import { iamConfig } from '../src/modules/staff-iam/config'
import { randomToken, seal } from '../src/modules/staff-iam/sessions'
import { installFastifyCoprocess } from '../src/server/core/coprocess'
import { PUBLISHABLE_KEY_HEADER } from '../src/server/core/publishable-key'
import {
  createRouteMatcher,
  FASTIFY_COPROCESS_ROUTES,
  STEP2A_FASTIFY_ROUTES,
  STEP2B1_FASTIFY_ROUTES,
  STEP2B2_FASTIFY_ROUTES,
} from '../src/server/core/routes-manifest'
import {
  CATALOG_CLI_VERSION_HEADER,
  DEFAULT_CLI_LATEST_VERSION,
  type StaffAuditLog,
} from '../src/shared/contracts'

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

async function createStep2B2PgFixture(t: TestContext) {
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

    CREATE TABLE "user" (
      id text PRIMARY KEY,
      email text NOT NULL,
      deleted_at timestamptz NULL
    );

    CREATE TABLE product (
      id text PRIMARY KEY,
      title text NOT NULL,
      handle text NOT NULL,
      status text NOT NULL DEFAULT 'published',
      thumbnail text NULL,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      deleted_at timestamptz NULL
    );

    CREATE TABLE product_variant (
      id text PRIMARY KEY,
      product_id text NOT NULL,
      title text NOT NULL,
      sku text NULL,
      variant_rank int NOT NULL DEFAULT 0,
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

    CREATE TABLE d4u_staff_access_audit (
      id serial PRIMARY KEY,
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      actor_id text NULL,
      action text NOT NULL,
      target_id text NULL,
      details jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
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
      occurred_at timestamptz NOT NULL DEFAULT now(),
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
      duration_ms int NOT NULL DEFAULT 0,
      safe_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb
    );

    CREATE TABLE d4u_content_record (
      id text PRIMARY KEY,
      key text NOT NULL,
      payload jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz NULL
    );

    CREATE TABLE d4u_customer_profile (
      customer_no text PRIMARY KEY,
      crm_id text NULL,
      display_name text NULL,
      phone text NULL,
      contact_channel text NULL,
      status text NOT NULL DEFAULT 'active',
      audit_status text NOT NULL DEFAULT 'ok',
      merged_into_customer_no text NULL,
      primary_medusa_customer_id text NULL,
      version int NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_customer_identity (
      id text PRIMARY KEY,
      customer_no text NOT NULL,
      email_normalized text NULL,
      medusa_customer_id text NULL,
      status text NOT NULL DEFAULT 'active',
      is_primary boolean NOT NULL DEFAULT false,
      verified_at timestamptz NULL,
      source text NOT NULL DEFAULT 'manual',
      snapshot_at timestamptz NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_order (
      id text PRIMARY KEY,
      order_no text NOT NULL,
      legacy_order_no text NULL,
      origin text NOT NULL DEFAULT 'flow',
      customer_no text NULL,
      medusa_order_id text NULL,
      fulfillment_mode text NOT NULL DEFAULT 'bespoke',
      status text NOT NULL DEFAULT 'active',
      current_stage text NULL,
      title text NULL,
      line_items jsonb NULL,
      currency_code text NOT NULL DEFAULT 'usd',
      minor_digits int NOT NULL DEFAULT 2,
      product_total_cents bigint NULL DEFAULT 10000,
      shipping_fee_cents bigint NOT NULL DEFAULT 0,
      adjustment_cents bigint NOT NULL DEFAULT 0,
      grand_total_cents bigint NOT NULL DEFAULT 10000,
      total_paid_cents bigint NOT NULL DEFAULT 0,
      paid_ratio_bps int NULL DEFAULT 2000,
      threshold_policy_code text NULL,
      shipping_carrier text NULL,
      tracking_number text NULL,
      tracking_url text NULL,
      sketch_at timestamptz NULL,
      cad_at timestamptz NULL,
      production_at timestamptz NULL,
      ready_at timestamptz NULL,
      shipping_at timestamptz NULL,
      delivered_at timestamptz NULL,
      preview_url text NULL,
      is_test boolean NOT NULL DEFAULT false,
      detail_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      version int NOT NULL DEFAULT 1,
      deleted_at timestamptz NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_order_progress_queue (
      order_id text PRIMARY KEY,
      customer_no text NULL,
      notify_bucket text NOT NULL DEFAULT 'sketch',
      stage_version_id text NULL,
      version_no int NOT NULL DEFAULT 1,
      latest_media_at timestamptz NULL,
      status text NOT NULL DEFAULT 'pending',
      trigger_source text NOT NULL DEFAULT 'manual',
      latest_link_id text NULL,
      latest_chat_delivery_id text NULL,
      notified_at timestamptz NULL,
      confirmed_at timestamptz NULL,
      dismissed_at timestamptz NULL,
      dismissed_by text NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_order_payment_allocation (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      amount_cents bigint NOT NULL DEFAULT 0,
      deleted_at timestamptz NULL
    );

    CREATE TABLE d4u_pds_media_file (
      drive_id text NOT NULL,
      pds_file_id text NOT NULL,
      order_no text NULL,
      stage_bucket text NULL,
      original_name text NULL,
      media_kind text NULL,
      bytes bigint NULL,
      width int NULL,
      height int NULL,
      duration_ms int NULL,
      status text NOT NULL DEFAULT 'committed',
      last_error text NULL,
      version_hint int NULL,
      retries int NOT NULL DEFAULT 0,
      source_created_at timestamptz NULL,
      source_updated_at timestamptz NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (drive_id, pds_file_id)
    );

    CREATE TABLE d4u_pds_sync_state (
      drive_id text PRIMARY KEY,
      status text NOT NULL DEFAULT 'idle',
      last_scanned_at timestamptz NULL,
      scanned_count int NOT NULL DEFAULT 0,
      committed_count int NOT NULL DEFAULT 0,
      last_error text NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_high_custom_pin_placement (
      scope text PRIMARY KEY,
      live_version int NULL,
      live_items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      updated_by text NULL,
      updated_at timestamptz NULL
    );

    CREATE TABLE d4u_high_custom_pin_draft (
      scope text PRIMARY KEY,
      revision int NOT NULL DEFAULT 0,
      items_json jsonb NULL,
      updated_by text NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_high_custom_pin_version (
      scope text NOT NULL,
      version int NOT NULL,
      items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      published_by text NOT NULL,
      summary text NOT NULL DEFAULT '',
      published_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (scope, version)
    );

    CREATE TABLE d4u_story_placement (
      placement text PRIMARY KEY,
      live_version int NULL,
      live_items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      updated_by text NULL,
      updated_at timestamptz NULL
    );

    CREATE TABLE d4u_story_draft (
      placement text PRIMARY KEY,
      revision int NOT NULL DEFAULT 0,
      items_json jsonb NULL,
      updated_by text NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_tracking_channel_config (
      channel text PRIMARY KEY,
      public_config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      secret_config_enc text NULL,
      delivery_engine text NOT NULL DEFAULT 'direct',
      mode text NOT NULL DEFAULT 'dry_run',
      test_event_code text NULL,
      version int NOT NULL DEFAULT 1,
      updated_by_open_id text NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_tracking_rule_state (
      id text PRIMARY KEY,
      document_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      revision int NOT NULL DEFAULT 0,
      published_version int NOT NULL DEFAULT 0,
      updated_by text NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_tracking_outbox_event (
      id text PRIMARY KEY,
      event_id text NOT NULL UNIQUE,
      event_name text NOT NULL,
      source text NOT NULL DEFAULT 'server',
      entity_type text NOT NULL,
      entity_id text NOT NULL,
      customer_id text NULL,
      order_type text NULL,
      payment_stage text NULL,
      currency text NULL,
      value_cents bigint NULL,
      status text NOT NULL DEFAULT 'pending',
      payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      retry_count int NOT NULL DEFAULT 0,
      max_retries int NOT NULL DEFAULT 5,
      lease_token text NULL,
      last_error text NULL,
      next_retry_at timestamptz NOT NULL DEFAULT now(),
      dispatched_at timestamptz NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_tracking_delivery_log (
      id text PRIMARY KEY,
      outbox_event_id text NOT NULL,
      event_id text NOT NULL,
      adapter text NOT NULL,
      mode text NOT NULL,
      status text NOT NULL,
      http_status int NULL,
      request_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      response_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      error_message text NULL,
      duration_ms int NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_attribution_record (
      id text PRIMARY KEY,
      entity_type text NOT NULL,
      entity_id text NOT NULL,
      customer_id text NULL,
      anonymous_id text NULL,
      crm_contact_id text NULL,
      zernio_visitor_id text NULL,
      first_utm_source text NULL,
      first_utm_campaign text NULL,
      first_ad_id text NULL,
      last_utm_source text NULL,
      last_utm_medium text NULL,
      last_utm_campaign text NULL,
      last_ad_id text NULL,
      last_adset_id text NULL,
      last_campaign_id text NULL,
      gclid text NULL,
      ttclid text NULL,
      fbp text NULL,
      epik text NULL,
      fbclid text NULL,
      fbc text NULL,
      source_locked boolean NOT NULL DEFAULT false,
      first_touch_json jsonb NULL,
      last_touch_json jsonb NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (entity_type, entity_id)
    );

    CREATE TABLE d4u_site_behavior_event (
      id text PRIMARY KEY,
      environment text NOT NULL,
      event_key text NOT NULL,
      event_name text NOT NULL,
      occurred_at timestamptz NOT NULL,
      anonymous_id text NULL,
      session_id text NULL,
      sequence int NULL,
      landing_page text NULL,
      page_path text NOT NULL,
      page_version text NULL,
      component_id text NULL,
      rule_version text NULL,
      action text NULL,
      channel text NULL,
      target_type text NULL,
      is_valid_inquiry_click boolean NOT NULL DEFAULT false,
      ad_account_id text NULL,
      ad_id text NULL,
      adset_id text NULL,
      campaign_id text NULL,
      utm_source text NULL,
      utm_medium text NULL,
      utm_campaign text NULL,
      utm_content text NULL,
      utm_term text NULL,
      attribution_match_type text NOT NULL DEFAULT 'missing',
      attribution_conflict_reason text NULL,
      visit_kind text NULL,
      duplicate_count int NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (environment, event_key)
    );

    CREATE TABLE d4u_tracking_inquiry_crm_event (
      id bigserial PRIMARY KEY,
      environment text NOT NULL,
      event_key text NOT NULL,
      event_name text NOT NULL,
      occurred_at timestamptz NOT NULL,
      channel text NULL,
      ad_account_id text NULL,
      ad_id text NULL,
      attribution_match_type text NOT NULL DEFAULT 'missing',
      created_at timestamptz NOT NULL DEFAULT now()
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

function signMarketingHubHeaders(opts: {
  method: string
  pathWithQuery: string
  rawBody?: string
  secret: string
  kid?: string
  issuer?: string
  audience?: string
  upstreamAppId: string
  actorOpenId: string
  actorMode?: 'human' | 'ai_assisted'
  aiTaskId?: string
  sessionId?: string
  requestId?: string
  nonce?: string
  timestamp?: string
}): Record<string, string> {
  const version = '1'
  const kid = opts.kid ?? 'v1'
  const issuer = opts.issuer ?? 'adme-marketing-hub'
  const audience = opts.audience ?? 'medusa-marketing-hub'
  const timestamp = opts.timestamp ?? String(Math.floor(Date.now() / 1000))
  const nonce = opts.nonce ?? randomToken().slice(0, 24)
  const actorMode = opts.actorMode ?? 'human'
  const sessionId = opts.sessionId ?? 'mh_sess_1'
  const requestId = opts.requestId ?? 'mh_req_1'
  const aiTaskId = opts.aiTaskId ?? ''
  const digest = createHash('sha256').update(opts.rawBody ?? '').digest('hex')
  const canonical = [
    version,
    kid,
    issuer,
    audience,
    timestamp,
    nonce,
    opts.method.toUpperCase(),
    opts.pathWithQuery,
    digest,
    opts.upstreamAppId,
    opts.actorOpenId,
    actorMode,
    aiTaskId,
    sessionId,
    requestId,
  ].join('\n')
  const signature = createHmac('sha256', opts.secret).update(canonical, 'utf8').digest('hex')
  return {
    'x-d4u-mh-version': version,
    'x-d4u-mh-kid': kid,
    'x-d4u-mh-issuer': issuer,
    'x-d4u-mh-audience': audience,
    'x-d4u-mh-timestamp': timestamp,
    'x-d4u-mh-nonce': nonce,
    'x-d4u-mh-upstream-app-id': opts.upstreamAppId,
    'x-d4u-mh-actor-open-id': opts.actorOpenId,
    'x-d4u-mh-actor-mode': actorMode,
    ...(aiTaskId ? { 'x-d4u-mh-ai-task-id': aiTaskId } : {}),
    'x-d4u-mh-session-id': sessionId,
    'x-d4u-mh-request-id': requestId,
    'x-d4u-mh-signature': signature,
  }
}

test('Step 2B-2 static architecture guards, manifest precision, fallback files, and 100% passthrough for Express-only routes', () => {
  const serverFiles = collectTsFiles(join(SRC_ROOT, 'server'))
  assert.ok(serverFiles.length >= 21, `Expected >= 21 files in src/server, got ${serverFiles.length}`)

  for (const file of serverFiles) {
    const content = readFileSync(file, 'utf8')
    const rel = relative(SRC_ROOT, file)
    const specifiers = extractImportSpecifiers(content)

    for (const spec of specifiers) {
      assert.equal(spec.startsWith('@medusajs/'), false, `Forbidden @medusajs/* import "${spec}" in ${rel}`)
      if (!rel.startsWith('server/woo-compat/')) {
        assert.equal(
          spec.includes('compat/woo-mobile') || spec.includes('plugins/woo-compat'),
          false,
          `Forbidden woo-compat import "${spec}" in ${rel}`,
        )
      }
    }

    const withoutComments = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    assert.doesNotMatch(withoutComments, /\.listen\s*\(/, `Server module ${rel} must never call .listen()`)
  }

  // Namespace isolation: store <-> admin must never cross-import; webhooks never imports store/admin.
  for (const file of collectTsFiles(join(SRC_ROOT, 'server', 'store'))) {
    const rel = relative(SRC_ROOT, file)
    for (const spec of extractImportSpecifiers(readFileSync(file, 'utf8'))) {
      assert.doesNotMatch(spec, /(?:^|\/)admin(?:\/|$)/, `Store ${rel} must not import Admin ("${spec}")`)
    }
  }
  for (const file of collectTsFiles(join(SRC_ROOT, 'server', 'admin'))) {
    const rel = relative(SRC_ROOT, file)
    for (const spec of extractImportSpecifiers(readFileSync(file, 'utf8'))) {
      assert.doesNotMatch(
        spec,
        /(?:^|\/)server\/store(?:\/|$)|^\.\.\/store(?:\/|$)/,
        `Admin ${rel} must not import Store ("${spec}")`,
      )
    }
  }
  for (const ns of ['auth', 'internal', 'webhooks']) {
    for (const file of collectTsFiles(join(SRC_ROOT, 'server', ns))) {
      const rel = relative(SRC_ROOT, file)
      for (const spec of extractImportSpecifiers(readFileSync(file, 'utf8'))) {
        assert.doesNotMatch(
          spec,
          /^\.\.\/(?:store|admin)(?:\/|$)/,
          `Isolated namespace ${rel} must not import store/admin ("${spec}")`,
        )
      }
    }
  }

  // One-way P0 Woo/CRM boundary across server/**, modules/**, and non-woocommerce lib/**.
  for (const dir of ['server', 'modules', 'lib']) {
    for (const file of collectTsFiles(join(SRC_ROOT, dir))) {
      const rel = relative(SRC_ROOT, file)
      if (/^lib\/woocommerce-|^server\/woo-compat\//i.test(rel)) continue
      for (const spec of extractImportSpecifiers(readFileSync(file, 'utf8'))) {
        assert.equal(
          spec.includes('compat/woo-mobile') || spec.includes('plugins/woo-compat'),
          false,
          `Non-Woo module ${rel} must never reverse-import Woo compat plugin ("${spec}")`,
        )
      }
    }
  }

  // Verify Step 2 counts and the cumulative manifest including Step 5A-1.
  const countEndpoints = (entries: readonly { methods: readonly string[] }[]) =>
    entries.reduce((sum, e) => sum + e.methods.length, 0)
  assert.equal(STEP2A_FASTIFY_ROUTES.length, 13)
  assert.equal(countEndpoints(STEP2A_FASTIFY_ROUTES), 15)
  assert.equal(STEP2B1_FASTIFY_ROUTES.length, 63)
  assert.equal(countEndpoints(STEP2B1_FASTIFY_ROUTES), 71)
  assert.equal(STEP2B2_FASTIFY_ROUTES.length, 113)
  assert.equal(countEndpoints(STEP2B2_FASTIFY_ROUTES), 122)
  assert.equal(FASTIFY_COPROCESS_ROUTES.length, 389)
  assert.equal(countEndpoints(FASTIFY_COPROCESS_ROUTES), 426)

  // Every migrated Step 2B-2 route must retain its Express src/api/**/route.ts fallback intact.
  const toFallbackRouteFile = (pattern: string) => {
    const segments = pattern
      .replace(/^\/+/, '')
      .split('/')
      .map(seg => (seg.startsWith(':') ? `[${seg.slice(1)}]` : seg))
    return join(SRC_ROOT, 'api', ...segments, 'route.ts')
  }
  for (const entry of STEP2B2_FASTIFY_ROUTES) {
    const fallbackFile = toFallbackRouteFile(entry.pattern)
    assert.equal(
      existsSync(fallbackFile),
      true,
      `Express fallback route missing for ${entry.pattern}: ${fallbackFile}`,
    )
  }

  // Verify manifest matcher keeps ALL req.scope, excluded commerce/pay, payment & Woo routes on Express.
  const matcher = createRouteMatcher(FASTIFY_COPROCESS_ROUTES)
  for (const [method, path] of [
    ['GET', '/admin/tracking/feeds/status'],
    ['GET', '/admin/tracking/feeds/audit'],
    ['GET', '/admin/tracking/feeds/sample'],
    ['POST', '/admin/catalog-cli/landing/validate'],
    ['GET', '/admin/catalog-cli/tracking/feeds/status'],
    ['GET', '/admin/catalog-cli/tracking/feeds/audit'],
    ['GET', '/admin/catalog-cli/tracking/feeds/sample'],
    ['GET', '/admin/catalog-cli/products/list'],
    ['GET', '/admin/catalog-cli/catalog/list'],
    ['GET', '/admin/catalog-cli/catalog/products/ring-1'],
    ['GET', '/admin/catalog-cli/categories/schema'],
    ['GET', '/admin/catalog-cli/taxonomy'],
    ['GET', '/admin/catalog-cli/storefront/config'],
    ['POST', '/admin/tracking/feeds/refresh'],
    ['POST', '/admin/catalog-cli/landing/preview'],
    ['POST', '/admin/catalog-cli/landing/ld_123/refresh'],
    ['POST', '/admin/catalog-cli/tracking/feeds/refresh'],
    ['POST', '/admin/catalog-cli/categories/rings/publish'],
    ['POST', '/admin/catalog-cli/media/prepare'],
    ['GET', '/admin/catalog-cli/whoami'],
  ] as const) assert.ok(matcher.match(method, path), path)
  const mustStayOnExpress: Array<[string, string]> = [
    // Step 2B-2 req.scope / Medusa-coupled routes still retained on Express
    ['PATCH', '/admin/unified-orders/ord_123/milestones'],
    ['POST', '/store/tracking/attribution'],
    // Excluded Medusa commerce/pay catalog-cli subdomains (writes stay on Express; read/link migrated in Step 3C)
    ['POST', '/admin/catalog-cli/pay/invoices'],
    ['POST', '/admin/catalog-cli/pay/invoices/1001/void'],
    // Protected payments / Woo write / CRM create / billing / native-anchor write routes
    ['POST', '/wp-json/cus365d/v1/auto_create_order'],
    ['POST', '/wp-json/wc/v3/orders'],
    ['POST', '/wp-json/wc/v3/orders/200001'],
    ['PUT', '/wp-json/wc/v3/orders/200001'],
    ['DELETE', '/wp-json/wc/v3/orders/200001'],
    ['POST', '/webhooks/oceanpayment'],
    ['POST', '/hooks/payment/paypal_paypal'],
    ['POST', '/admin/invoices'],
    ['POST', '/admin/invoices/200001'],
    ['POST', '/admin/invoices/200001/void'],
    ['POST', '/admin/invoices/200001/payment-policy'],
    ['POST', '/admin/invoices/200001/resend'],
    ['POST', '/admin/custom-orders/co_1/payments'],
    ['POST', '/admin/custom-orders/co_1/cancel'],
    ['POST', '/admin/payment-cards/cc_1/payments'],
    ['POST', '/admin/order-center/orders/ord_1/actions'],
    ['POST', '/store/checkout/attempts'],
  ]
  for (const [method, url] of mustStayOnExpress) {
    assert.equal(
      matcher.match(method, url),
      undefined,
      `Express-only route must NOT match Fastify manifest: ${method} ${url}`,
    )
  }

  // POST validation preflight must select the static route, never GET /:id.
  assert.equal(
    matcher.match('OPTIONS', '/admin/catalog-cli/landing/validate', {
      'access-control-request-method': 'POST',
    })?.pattern,
    '/admin/catalog-cli/landing/validate',
  )
})

test('real http.Server Step 2B-2 coprocess: unified-orders, order-media, marketing-hub, tracking (admin/store/webhook), catalog-cli 426 & banners/media, passthrough, and kill switch', async t => {
  resetGracefulShutdownForTests()
  await closeSharedPools()
  t.after(async () => {
    resetGracefulShutdownForTests()
    await closeSharedPools()
  })

  const pglite = await createStep2B2PgFixture(t)
  const dbUrl = 'postgres://step2b2-fastify-domains-test/db'
  const secretKey = randomToken()
  const cookieSecret = randomToken()
  const jwtSecret = randomToken()
  const consoleBffSecret = randomToken()
  const trackingEncKey = Buffer.alloc(32, 0x33).toString('base64')
  const mhSecret = 'marketing-hub-signing-secret-step2b2-unique'
  const crmInquiryWebhookSecret = 'crm-inquiry-webhook-secret-step2b2'

  setEnv(t, {
    DATABASE_URL: dbUrl,
    BUSINESS_ENVIRONMENT: 'test',
    FASTIFY_COPROCESS_ENABLED: 'true',
    STORE_CORS: 'https://shop.365d4u.com',
    ADMIN_CORS: 'https://admin.365d4u.com',
    AUTH_CORS: 'https://console.365d4u.test',
    ANALYTICS_STOREFRONT_ORIGIN: 'https://shop.365d4u.com',
    STOREFRONT_URL: 'https://testmedusa.365d4u.com',
    CRM_INTEGRATION_ENABLED: 'true',
    CRM_INTEGRATION_SECRET: 'crm-secret-step2b2-test',
    STAFF_IAM_ENABLED: 'true',
    STAFF_ACCESS_ENABLED: 'true',
    STAFF_CONSOLE_ORIGIN: 'https://console.365d4u.test',
    STAFF_CONSOLE_BASE_PATH: '',
    STAFF_CONSOLE_BFF_SECRET: consoleBffSecret,
    STAFF_IAM_UPSTREAM_APP_ID: 'app-step2b2',
    IAM_ISSUER: 'https://iam.365d4u.test',
    IAM_CLIENT_ID: 'client-step2b2',
    IAM_CLIENT_SECRET: randomToken(),
    IAM_SCOPES: 'openid profile',
    IAM_RESOURCE: 'https://api.365d4u.test/resource',
    IAM_INTERNAL_RESOURCE: 'https://api.365d4u.test/internal',
    IAM_REDIRECT_URI: 'https://api.365d4u.test/auth/staff/iam/callback',
    STAFF_IAM_TOKEN_ENCRYPTION_KEY: secretKey,
    TRACKING_CONFIG_ENCRYPTION_KEY: trackingEncKey,
    MEDUSA_TRACKING_WEBHOOK_SECRET: crmInquiryWebhookSecret,
    MARKETING_HUB_S2S_ENABLED: 'true',
    MARKETING_HUB_S2S_SIGNING_KID: 'v1',
    MARKETING_HUB_S2S_SIGNING_SECRET: mhSecret,
    MARKETING_HUB_S2S_ISSUER: 'adme-marketing-hub',
    MARKETING_HUB_S2S_AUDIENCE: 'medusa-marketing-hub',
    D4U_CLI_MIN_VERSION: '0.17.0',
    D4U_CLI_LATEST_VERSION: DEFAULT_CLI_LATEST_VERSION,
    MEDUSA_MEDIA_PROVIDER: 'r2',
    R2_BUCKET: 'test-direct',
    R2_ACCESS_KEY_ID: 'r2-test-key',
    R2_SECRET_ACCESS_KEY: 'r2-test-secret',
    R2_ENDPOINT: 'https://' + '0'.repeat(32) + '.r2.cloudflarestorage.com',
    R2_PUBLIC_URL: undefined,
    R2_PREFIX: undefined,
    JWT_SECRET: jwtSecret,
    COOKIE_SECRET: cookieSecret,
  })

  const cfg = iamConfig()
  const superSid = randomToken()
  const limitedSid = randomToken()
  const superCliToken = cliBearer(cfg, superSid)
  const limitedCliToken = cliBearer(cfg, limitedSid)

  await pglite.exec(`
    INSERT INTO api_key(id, token, type, revoked_at) VALUES
      ('apk_2b2', 'pk_live_2b2', 'publishable', NULL);
    INSERT INTO publishable_api_key_sales_channel(id, publishable_key_id, sales_channel_id)
      VALUES ('pksc_2b2', 'apk_2b2', 'sc_main');

    INSERT INTO "user"(id, email) VALUES
      ('user_super', 'super@365d4u.test'),
      ('user_limited', 'limited@365d4u.test');

    INSERT INTO d4u_staff_directory_state(upstream_provider, upstream_app_id, revision, directory_fresh, last_synced_at, last_trusted_at)
      VALUES ('feishu', 'app-step2b2', 'rev-2b2', true, now(), now());
    INSERT INTO d4u_staff_directory_department(id, upstream_provider, upstream_app_id, name, direct_member_count, total_member_count)
      VALUES ('dept_ops', 'feishu', 'app-step2b2', 'Operations', 2, 2);
    INSERT INTO d4u_staff_directory_employee(upstream_provider, upstream_app_id, open_id, name, listed, departed, memberships_known) VALUES
      ('feishu', 'app-step2b2', 'open_super', 'Super Admin', true, false, true),
      ('feishu', 'app-step2b2', 'open_limited', 'Limited Staff', true, false, true);
    INSERT INTO d4u_staff_directory_membership(upstream_provider, upstream_app_id, open_id, department_id) VALUES
      ('feishu', 'app-step2b2', 'open_super', 'dept_ops'),
      ('feishu', 'app-step2b2', 'open_limited', 'dept_ops');
    INSERT INTO d4u_staff_direct_grant(upstream_provider, upstream_app_id, open_id, is_super_admin, permissions) VALUES
      ('feishu', 'app-step2b2', 'open_super', true, ARRAY[]::text[]),
      ('feishu', 'app-step2b2', 'open_limited', false, ARRAY['reviews']::text[]);
    INSERT INTO d4u_staff_iam_binding(id, issuer, subject, user_id, upstream_provider, upstream_app_id, upstream_subject, display_name) VALUES
      ('bind_super', '${cfg.issuer}', 'sub_super', 'user_super', 'feishu', 'app-step2b2', 'open_super', 'Super Admin'),
      ('bind_limited', '${cfg.issuer}', 'sub_limited', 'user_limited', 'feishu', 'app-step2b2', 'open_limited', 'Limited Staff');

    INSERT INTO d4u_customer_profile(customer_no, display_name, status) VALUES
      ('CUS2001', 'Alice Tester', 'active');
    INSERT INTO d4u_order(id, order_no, origin, customer_no, fulfillment_mode, status, current_stage, title, product_total_cents, shipping_fee_cents, grand_total_cents, total_paid_cents) VALUES
      ('ord_u_1', 'CD2001', 'website_manual', 'CUS2001', 'bespoke', 'active', 'sketch', 'Custom Diamond Ring', 50000, 0, 50000, 10000);
    INSERT INTO d4u_pds_sync_state(drive_id, status, scanned_count, committed_count) VALUES
      ('1070', 'idle', 5, 2);
    INSERT INTO d4u_content_record(id, key, payload) VALUES
      ('cr_home', 'homepage_settings', '{"slides":[],"version":"rev-banner-1"}'::jsonb);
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

  const auditLogs: StaffAuditLog[] = []
  t.mock.method(auditQueue, 'add', (row: StaffAuditLog) => {
    auditLogs.push(row)
  })

  // In-memory replay nonce store for Marketing Hub S2S verification.
  const usedNonces = new Set<string>()
  t.mock.method(nonceStore, 'reserve', async (key: string) => {
    if (usedNonces.has(key)) return false
    usedNonces.add(key)
    return true
  })

  // Controllable store tracking rate limiter for testing 429 behavior.
  let rateLimitBehavior = false
  const fastifyHandled: Array<{ method: string; url: string; route: string }> = []
  const expressReceived: Array<{ method: string; originalUrl: string; rawBodyText: string }> = []

  const installed = installFastifyCoprocess({
    force: true,
    once: true,
    registerShutdown: true,
    store: {
      trackingRateLimiter: async (_req, res, next) => {
        if (rateLimitBehavior) {
          res.setHeader('Retry-After', '42')
          res.status(429).json({ code: 'RATE_LIMITED', retry_after_seconds: 42 })
          return
        }
        next()
      },
    },
    onHandled: info => fastifyHandled.push(info),
  })
  assert.ok(installed)
  t.after(async () => {
    await installed.close()
  })

  const expressApp = express()
  expressApp.use((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      expressReceived.push({
        method: req.method,
        originalUrl: req.originalUrl,
        rawBodyText: raw.toString('utf8'),
      })
      res.status(200).json({
        handled_by: 'express',
        method: req.method,
        originalUrl: req.originalUrl,
        raw_text: raw.toString('utf8'),
      })
    })
  })

  const rawServer = http.createServer((req, res) => expressApp(req, res))
  const server = GracefulShutdownServer.create(rawServer.listen(0, '127.0.0.1'))
  await once(rawServer, 'listening')
  t.after(async () => {
    await server.shutdown(500).catch(() => {})
  })
  await installed.coprocess.prepare()

  const base = `http://127.0.0.1:${(rawServer.address() as AddressInfo).port}`
  const superCookie = `d4u_staff_iam_sid=${superSid}`
  const limitedCookie = `d4u_staff_iam_sid=${limitedSid}`

  // =========================================================================
  // 1. Domain 1: /admin/unified-orders/* & /admin/order-media/*
  // =========================================================================
  {
    // Unauthenticated -> 401 + private/no-store headers
    const unauth = await fetch(`${base}/admin/unified-orders`)
    assert.equal(unauth.status, 401)
    assert.equal(unauth.headers.get('cache-control'), 'private, no-store, max-age=0')
    assert.equal(unauth.headers.get('pragma'), 'no-cache')

    // CRM integration key blocked by root crmIntegrationAccess -> 403 CRM_SCOPE_FORBIDDEN
    const crmBlocked = await fetch(`${base}/admin/unified-orders`, {
      headers: { 'x-d4u-integration-key': 'crm-secret-step2b2-test' },
    })
    assert.equal(crmBlocked.status, 403)
    assert.equal(((await crmBlocked.json()) as any).code, 'CRM_SCOPE_FORBIDDEN')

    // Limited staff (reviews only) -> 403 RBAC denial
    const forbidden = await fetch(`${base}/admin/unified-orders`, {
      headers: { cookie: limitedCookie },
    })
    assert.equal(forbidden.status, 403)

    // Super admin IAM cookie -> 200 list unified orders & products & pds-logs
    const okList = await fetch(`${base}/admin/unified-orders`, {
      headers: { cookie: superCookie, origin: 'https://admin.365d4u.com' },
    })
    assert.equal(okList.status, 200)
    assert.equal(okList.headers.get('access-control-allow-origin'), 'https://admin.365d4u.com')
    const listBody = (await okList.json()) as any
    assert.equal(listBody.orders.length, 1)
    assert.equal(listBody.orders[0].order_no, 'CD2001')

    const okProducts = await fetch(`${base}/admin/unified-orders/products`, {
      headers: { cookie: superCookie },
    })
    assert.equal(okProducts.status, 200)
    assert.deepEqual(await okProducts.json(), { products: [] })

    const okPdsLogs = await fetch(`${base}/admin/order-media/pds-logs`, {
      headers: { cookie: superCookie },
    })
    assert.equal(okPdsLogs.status, 200)
    assert.equal(okPdsLogs.headers.get('cache-control'), 'private, no-store')
    assert.equal(okPdsLogs.headers.get('pragma'), 'no-cache')
    const logsBody = (await okPdsLogs.json()) as any
    assert.equal(logsBody.drives.length, 1)
    assert.equal(logsBody.drives[0].drive_id, '1070')

    // Dual-auth /admin/order-media/pds-import/plan (exempt from adminIntegrationAccess; accepts IAM cookie OR CLI Bearer)
    const pdsUnauth = await fetch(`${base}/admin/order-media/pds-import/plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(pdsUnauth.status, 401)
    assert.equal(((await pdsUnauth.json()) as any).code, 'IAM_LOGIN_REQUIRED')

    const pdsForbidden = await fetch(`${base}/admin/order-media/pds-import/plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${limitedCliToken}` },
      body: '{}',
    })
    assert.equal(pdsForbidden.status, 403)
    assert.equal(((await pdsForbidden.json()) as any).code, 'ORDER_ACCESS_DENIED')

    const pdsCliReachesHandler = await fetch(`${base}/admin/order-media/pds-import/plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${superCliToken}` },
      body: '{}',
    })
    assert.equal(pdsCliReachesHandler.status, 400)
    assert.equal(((await pdsCliReachesHandler.json()) as any).code, 'INVALID_PDS_REQUEST')

    // POST /admin/unified-orders is now migrated to Fastify (401 without IAM auth); PATCH /:id/milestones stays on Express
    const expressBefore = expressReceived.length
    const fastifyCreate = await fetch(`${base}/admin/unified-orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'requires-iam' }),
    })
    assert.equal(fastifyCreate.status, 401)

    const passthroughMilestone = await fetch(`${base}/admin/unified-orders/ord_u_1/milestones`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ version: 1 }),
    })
    assert.equal(passthroughMilestone.status, 200)
    assert.equal(((await passthroughMilestone.json()) as any).handled_by, 'express')
    assert.equal(expressReceived.length, expressBefore + 1)
  }

  // =========================================================================
  // 2. Domain 2: /admin/marketing-hub/* (Isolated S2S HMAC auth, ZERO IAM cookie interference)
  // =========================================================================
  {
    // Even with a valid Super Admin IAM cookie, missing MH HMAC headers MUST fail with 401 INVALID_SIGNATURE
    // (NOT standard IAM/RBAC).
    const cookieOnly = await fetch(`${base}/admin/marketing-hub/capabilities`, {
      headers: { cookie: superCookie },
    })
    assert.equal(cookieOnly.status, 401)
    assert.equal(cookieOnly.headers.get('cache-control'), 'private, no-store')
    assert.equal(((await cookieOnly.json()) as any).code, 'INVALID_SIGNATURE')

    // CRM key blocked -> 403 CRM_SCOPE_FORBIDDEN
    const mhCrm = await fetch(`${base}/admin/marketing-hub/capabilities`, {
      headers: { 'x-d4u-integration-key': 'crm-secret-step2b2-test' },
    })
    assert.equal(mhCrm.status, 403)
    assert.equal(((await mhCrm.json()) as any).code, 'CRM_SCOPE_FORBIDDEN')

    // Valid HMAC S2S GET /admin/marketing-hub/capabilities WITHOUT any IAM cookie -> 200!
    const capPath = '/admin/marketing-hub/capabilities'
    const capHeaders = signMarketingHubHeaders({
      method: 'GET',
      pathWithQuery: capPath,
      secret: mhSecret,
      upstreamAppId: 'app-step2b2',
      actorOpenId: 'open_super',
    })
    const capOk = await fetch(`${base}${capPath}`, { headers: capHeaders })
    assert.equal(capOk.status, 200)
    const capBody = (await capOk.json()) as any
    assert.equal(capBody.actor.open_id, 'open_super')
    assert.equal(capBody.for_you.can_publish, true)

    // Replay of the same nonce -> 401 REPLAY_DETECTED
    const capReplay = await fetch(`${base}${capPath}`, { headers: capHeaders })
    assert.equal(capReplay.status, 401)
    assert.equal(((await capReplay.json()) as any).code, 'REPLAY_DETECTED')

    // Bare prefix GET /admin/marketing-hub with valid HMAC -> 404 Not Found
    const barePath = '/admin/marketing-hub'
    const bareRes = await fetch(`${base}${barePath}`, {
      headers: signMarketingHubHeaders({
        method: 'GET',
        pathWithQuery: barePath,
        secret: mhSecret,
        upstreamAppId: 'app-step2b2',
        actorOpenId: 'open_super',
      }),
    })
    assert.equal(bareRes.status, 404)

    // Valid HMAC POST /admin/marketing-hub/high-custom-pins/all/validate over exact rawBody -> 200
    const validatePath = '/admin/marketing-hub/high-custom-pins/all/validate'
    const rawPayload = '{"items": []}' // intentional whitespace to verify exact rawBody bytes!
    const valOk = await fetch(`${base}${validatePath}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...signMarketingHubHeaders({
          method: 'POST',
          pathWithQuery: validatePath,
          rawBody: rawPayload,
          secret: mhSecret,
          upstreamAppId: 'app-step2b2',
          actorOpenId: 'open_super',
        }),
      },
      body: rawPayload,
    })
    assert.equal(valOk.status, 200)
    assert.deepEqual(await valOk.json(), { valid: true, items: [], count: 0 })

    // Tampered body after signing -> 401 INVALID_SIGNATURE
    const tampered = await fetch(`${base}${validatePath}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...signMarketingHubHeaders({
          method: 'POST',
          pathWithQuery: validatePath,
          rawBody: '{"items":[]}',
          secret: mhSecret,
          upstreamAppId: 'app-step2b2',
          actorOpenId: 'open_super',
        }),
      },
      body: '{"items": []}',
    })
    assert.equal(tampered.status, 401)
    assert.equal(((await tampered.json()) as any).code, 'INVALID_SIGNATURE')

    // Limited actor (no for-you-select) -> 403 PERMISSION_DENIED on list
    const listPath = '/admin/marketing-hub/high-custom-pins'
    const mhForbidden = await fetch(`${base}${listPath}`, {
      headers: signMarketingHubHeaders({
        method: 'GET',
        pathWithQuery: listPath,
        secret: mhSecret,
        upstreamAppId: 'app-step2b2',
        actorOpenId: 'open_limited',
      }),
    })
    assert.equal(mhForbidden.status, 403)

    // Malformed JSON -> 400 INVALID_BODY (redacted)
    const mhBadJson = await fetch(`${base}${validatePath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    })
    assert.equal(mhBadJson.status, 400)
    assert.deepEqual(await mhBadJson.json(), { code: 'INVALID_BODY' })

    // Disabled switch -> 503 MARKETING_HUB_DISABLED (even on malformed JSON)
    process.env.MARKETING_HUB_S2S_ENABLED = 'false'
    const mhDisabled = await fetch(`${base}${validatePath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    })
    assert.equal(mhDisabled.status, 503)
    assert.deepEqual(await mhDisabled.json(), { code: 'MARKETING_HUB_DISABLED' })
    process.env.MARKETING_HUB_S2S_ENABLED = 'true'
  }

  // =========================================================================
  // 3. Domain 3: tracking (Admin + Store + CRM inquiry webhook)
  // =========================================================================
  {
    // Admin tracking: 401 unauth, 403 limited, 200 super admin
    const trUnauth = await fetch(`${base}/admin/tracking/schema`)
    assert.equal(trUnauth.status, 401)

    const trForbidden = await fetch(`${base}/admin/tracking/schema`, {
      headers: { cookie: limitedCookie },
    })
    assert.equal(trForbidden.status, 403)

    const trSchema = await fetch(`${base}/admin/tracking/schema`, {
      headers: { cookie: superCookie },
    })
    assert.equal(trSchema.status, 200)
    assert.equal(trSchema.headers.get('cache-control'), 'private, no-store')
    assert.equal(((await trSchema.json()) as any).schema_version, 1)

    const trOverview = await fetch(`${base}/admin/tracking/overview`, {
      headers: { cookie: superCookie },
    })
    assert.equal(trOverview.status, 200)
    assert.ok(((await trOverview.json()) as any).counts)

    // Admin tracking inquiry-summary: privateStoreHeaders + validation
    const trSummaryUnauth = await fetch(`${base}/admin/tracking/inquiry-summary`)
    assert.equal(trSummaryUnauth.status, 401)
    assert.equal(trSummaryUnauth.headers.get('referrer-policy'), 'no-referrer')

    const trSummaryBad = await fetch(`${base}/admin/tracking/inquiry-summary?unknown=1`, {
      headers: { cookie: superCookie },
    })
    assert.equal(trSummaryBad.status, 400)
    assert.deepEqual(await trSummaryBad.json(), { code: 'UNSUPPORTED_FILTER' })

    // Admin tracking secret write: req.secure parity via X-Forwarded-Proto
    const secretHttp = await fetch(`${base}/admin/tracking/channels/meta/secret`, {
      method: 'PUT',
      headers: {
        cookie: superCookie,
        origin: 'https://api.365d4u.test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ clear: true }),
    })
    assert.equal(secretHttp.status, 403)
    assert.deepEqual(await secretHttp.json(), { code: 'HTTPS_REQUIRED' })

    const secretHttps = await fetch(`${base}/admin/tracking/channels/meta/secret`, {
      method: 'PUT',
      headers: {
        cookie: superCookie,
        origin: 'https://api.365d4u.test',
        'x-forwarded-proto': 'https',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ clear: true }),
    })
    assert.equal(secretHttps.status, 200)
    assert.equal(((await secretHttps.json()) as any).has_secret, false)

    // Admin tracking dispatch & feeds/refresh are now handled by Fastify (401 without IAM auth)
    const trDispatch = await fetch(`${base}/admin/tracking/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(trDispatch.status, 401)
    const trFeeds = await fetch(`${base}/admin/tracking/feeds/refresh`, { method: 'POST' })
    assert.equal(trFeeds.status, 401)

    // Store tracking: config (SWR Cache-Control) & behavior (publishable key, CORS, rate limit, no-store)
    const stNoKey = await fetch(`${base}/store/tracking/behavior`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(stNoKey.status, 400)

    const stConfig = await fetch(`${base}/store/tracking/config`, {
      headers: { [PUBLISHABLE_KEY_HEADER]: 'pk_live_2b2', origin: 'https://shop.365d4u.com' },
    })
    assert.equal(stConfig.status, 200)
    assert.equal(
      stConfig.headers.get('cache-control'),
      'public, max-age=60, stale-while-revalidate=300',
    )
    assert.equal(stConfig.headers.get('access-control-allow-origin'), 'https://shop.365d4u.com')

    const behaviorPayload = {
      environment: 'test',
      event_key: 'beh_step2b2_1',
      event_name: 'inquiry_click',
      page_path: '/custom365d',
      occurred_at: '2026-12-21T00:00:00Z',
      channel: 'sms',
      target_type: 'direct_chat',
      action: 'click',
    }
    const stBehOk = await fetch(`${base}/store/tracking/behavior`, {
      method: 'POST',
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_2b2',
        origin: 'https://shop.365d4u.com',
        'content-type': 'application/json',
      },
      body: JSON.stringify(behaviorPayload),
    })
    assert.equal(stBehOk.status, 202)
    assert.equal(stBehOk.headers.get('cache-control'), 'no-store')
    assert.equal(stBehOk.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(stBehOk.headers.get('access-control-allow-origin'), 'https://shop.365d4u.com')
    assert.deepEqual(await stBehOk.json(), { accepted: 1 })

    // Malformed JSON on /store/tracking/behavior -> 400 INVALID_BEHAVIOR (redacted)
    const stBehBadJson = await fetch(`${base}/store/tracking/behavior`, {
      method: 'POST',
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_2b2',
        'content-type': 'application/json',
      },
      body: '{invalid',
    })
    assert.equal(stBehBadJson.status, 400)
    assert.deepEqual(await stBehBadJson.json(), { code: 'INVALID_BEHAVIOR' })

    // Rate limited -> 429 RATE_LIMITED + Retry-After
    rateLimitBehavior = true
    const stBehLimited = await fetch(`${base}/store/tracking/behavior`, {
      method: 'POST',
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_2b2',
        'content-type': 'application/json',
      },
      body: JSON.stringify(behaviorPayload),
    })
    rateLimitBehavior = false
    assert.equal(stBehLimited.status, 429)
    assert.equal(stBehLimited.headers.get('retry-after'), '42')
    assert.equal(((await stBehLimited.json()) as any).code, 'RATE_LIMITED')

    // Attribution stays on Express. Events now require a Store publishable key.
    const stAttr = await fetch(`${base}/store/tracking/attribution`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(((await stAttr.json()) as any).handled_by, 'express')
    const stEvt = await fetch(`${base}/store/tracking/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(stEvt.status, 400)
    assert.equal(((await stEvt.json()) as any).type, 'not_allowed')

    // Webhook: POST /webhooks/tracking/crm-inquiry (HMAC-SHA256 over rawBody)
    const ts = String(Math.floor(Date.now() / 1000))
    const inquiryRaw = JSON.stringify({
      eventId: 'evt_crm_inq_1',
      eventType: 'inquiry.contacted',
      dedupKey: 'dedup_crm_inq_1',
      occurredAt: '2026-12-21T01:00:00Z',
      workspaceId: '1001',
      crmCustomerId: '2002',
      conversationId: '3003',
      channel: 'whatsapp',
    })
    const sig = createHmac('sha256', crmInquiryWebhookSecret)
      .update(`${ts}.`)
      .update(inquiryRaw)
      .digest('hex')

    const whBadSig = await fetch(`${base}/webhooks/tracking/crm-inquiry`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-d4u-timestamp': ts,
        'x-d4u-signature': 'sha256=' + '0'.repeat(64),
        'x-d4u-event-id': 'evt_crm_inq_1',
      },
      body: inquiryRaw,
    })
    assert.equal(whBadSig.status, 401)
    assert.deepEqual(await whBadSig.json(), { ok: false })

    const whBadJson = await fetch(`${base}/webhooks/tracking/crm-inquiry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad',
    })
    assert.equal(whBadJson.status, 400)
    assert.deepEqual(await whBadJson.json(), { ok: false })

    const whOk = await fetch(`${base}/webhooks/tracking/crm-inquiry`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-d4u-timestamp': ts,
        'x-d4u-signature': `sha256=${sig}`,
        'x-d4u-event-id': 'evt_crm_inq_1',
      },
      body: inquiryRaw,
    })
    assert.equal(whOk.status, 200)
    assert.deepEqual(await whOk.json(), { ok: true })
  }

  // =========================================================================
  // 4. Domain 4: /admin/catalog-cli/* pure PG subdomains (426 version gate, CLI auth, audit, banners/media)
  // =========================================================================
  {
    const auditBefore = auditLogs.length

    // Native site routes share the real version, IAM and audit hooks even on denied requests.
    const siteUrl = base + '/admin/catalog-cli/site/rollback'
    const siteHeaders = { [CATALOG_CLI_VERSION_HEADER]: '0.17.0', 'x-d4u-actor-mode': 'ai' }
    assert.equal((await fetch(siteUrl, { method: 'POST' })).status, 426)
    assert.equal((await fetch(siteUrl, { method: 'POST', headers: { ...siteHeaders, cookie: superCookie } })).status, 401)
    const siteDenied = await fetch(siteUrl, { method: 'POST', headers: {
      ...siteHeaders, authorization: 'Bearer ' + limitedCliToken,
    } })
    assert.equal(siteDenied.status, 403)
    assert.equal((await siteDenied.json() as {code:string}).code, 'SITE_PERMISSION_DENIED')
    assert.ok(auditLogs.some(row => row.actor_id === 'user_limited' && row.cli_command === 'site.rollback' &&
      row.safe_summary_json.actor_mode === 'ai_assisted' && row.status_code === 403))

    // Missing or outdated CLI version -> HTTP 426 CLI_UPGRADE_REQUIRED + version headers + audit denied
    const upgradeMissing = await fetch(`${base}/admin/catalog-cli/banners`)
    assert.equal(upgradeMissing.status, 426)
    assert.equal(upgradeMissing.headers.get('cache-control'), 'private, no-store')
    assert.equal(upgradeMissing.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(upgradeMissing.headers.get('x-d4u-cli-min-version'), '0.17.0')
    assert.equal(upgradeMissing.headers.get('x-d4u-cli-latest-version'), DEFAULT_CLI_LATEST_VERSION)
    assert.equal(((await upgradeMissing.json()) as any).code, 'CLI_UPGRADE_REQUIRED')

    const upgradeOld = await fetch(`${base}/admin/catalog-cli/banners`, {
      headers: {
        [CATALOG_CLI_VERSION_HEADER]: '0.16.9',
        authorization: `Bearer ${superCliToken}`,
      },
    })
    assert.equal(upgradeOld.status, 426)
    assert.equal(((await upgradeOld.json()) as any).min_version, '0.17.0')

    // Valid CLI version + IAM browser cookie (NO CLI Bearer) -> 401 (isolated from IAM cookie auth!)
    const cliCookieOnly = await fetch(`${base}/admin/catalog-cli/banners`, {
      headers: {
        [CATALOG_CLI_VERSION_HEADER]: '0.17.0',
        cookie: superCookie,
      },
    })
    assert.equal(cliCookieOnly.status, 401)

    // Valid CLI version + limited CLI token (only reviews) -> 403 on banners & banners/media/prepare, 200 on reviews/list
    const cliBannersForbidden = await fetch(`${base}/admin/catalog-cli/banners`, {
      headers: {
        [CATALOG_CLI_VERSION_HEADER]: '0.17.0',
        authorization: `Bearer ${limitedCliToken}`,
      },
    })
    assert.equal(cliBannersForbidden.status, 403)

    const cliBannerMediaForbidden = await fetch(`${base}/admin/catalog-cli/banners/media/prepare`, {
      method: 'POST',
      headers: {
        [CATALOG_CLI_VERSION_HEADER]: '0.17.0',
        authorization: `Bearer ${limitedCliToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        kind: 'image',
        slot: 'pc',
        filename: 'hero.webp',
        content_type: 'image/webp',
        content_length: 128,
      }),
    })
    assert.equal(cliBannerMediaForbidden.status, 403)
    assert.equal(((await cliBannerMediaForbidden.json()) as any).permission, 'store-settings-edit')

    const cliReviewsOk = await fetch(`${base}/admin/catalog-cli/reviews/list`, {
      headers: {
        [CATALOG_CLI_VERSION_HEADER]: '0.17.0',
        authorization: `Bearer ${limitedCliToken}`,
        'x-d4u-cli-command': 'reviews list',
      },
    })
    assert.equal(cliReviewsOk.status, 200)

    // Valid CLI version + super admin CLI token -> 200 on all pure PG content/ops subdomains!
    const superCliHeaders = {
      [CATALOG_CLI_VERSION_HEADER]: '0.17.0',
      authorization: `Bearer ${superCliToken}`,
      'user-agent': 'd4u-cli/0.17.0',
    }

    const cliBannersOk = await fetch(`${base}/admin/catalog-cli/banners`, {
      headers: { ...superCliHeaders, 'x-d4u-cli-command': 'banner list' },
    })
    assert.equal(cliBannersOk.status, 200)
    const bannerData = (await cliBannersOk.json()) as any
    assert.match(bannerData.revision, /^[a-f0-9]{64}$/)
    assert.ok(Array.isArray(bannerData.slides))

    // banners/media/prepare & banners/media/complete end-to-end route execution
    const prepareRes = await fetch(`${base}/admin/catalog-cli/banners/media/prepare`, {
      method: 'POST',
      headers: {
        ...superCliHeaders,
        'x-d4u-cli-command': 'banner upload',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        kind: 'image',
        slot: 'pc',
        filename: 'hero-banner.webp',
        content_type: 'image/webp',
        content_length: 256,
      }),
    })
    assert.equal(prepareRes.status, 200)
    const prepareBody = (await prepareRes.json()) as any
    assert.equal(typeof prepareBody.upload_ticket, 'string')
    assert.ok(prepareBody.upload_ticket.length > 20)
    assert.equal(typeof prepareBody.upload_url, 'string')

    // banners/media/complete reaches handler and rejects tampered ticket with 403 (no R2 network call)
    const completeBadTicket = await fetch(`${base}/admin/catalog-cli/banners/media/complete`, {
      method: 'POST',
      headers: {
        ...superCliHeaders,
        'x-d4u-cli-command': 'banner upload',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        kind: 'image',
        slot: 'pc',
        upload_ticket: 'invalid-ticket-signature',
      }),
    })
    assert.equal(completeBadTicket.status, 403)

    // Verify stories, high-custom-pins, daily, landing/schema, tracking/schema all return 200
    for (const cliPath of [
      '/admin/catalog-cli/stories',
      '/admin/catalog-cli/high-custom-pins',
      '/admin/catalog-cli/daily/list',
      '/admin/catalog-cli/landing/schema',
      '/admin/catalog-cli/tracking/schema',
    ]) {
      const r = await fetch(`${base}${cliPath}`, { headers: superCliHeaders })
      assert.equal(r.status, 200, `Expected 200 for ${cliPath}, got ${r.status}`)
    }

    // Verify CLI staffAudit recorded both the 426 upgrade denial and 200 banner upload!
    const newAudits = auditLogs.slice(auditBefore)
    assert.ok(
      newAudits.some(
        a =>
          a.status_code === 426 &&
          a.outcome === 'denied' &&
          a.safe_summary_json?.error_code === 'CLI_UPGRADE_REQUIRED',
      ),
      'Expected 426 CLI_UPGRADE_REQUIRED audit entry',
    )
    assert.ok(
      newAudits.some(
        a =>
          a.source_channel === 'cli' &&
          a.actor_id === 'user_super' &&
          a.status_code === 200 &&
          a.cli_version === '0.17.0' &&
          a.cli_command === 'banner upload',
      ),
      'Expected 200 banner upload CLI audit entry',
    )

    // Excluded commerce/pay-write CLI routes pass through untouched to Express!
    const expressBefore = expressReceived.length
    for (const [method, url] of [
      ['POST', '/admin/catalog-cli/pay/invoices'],
      ['POST', '/admin/catalog-cli/pay/invoices/1001/void'],
    ] as const) {
      const r = await fetch(`${base}${url}`, {
        method,
        ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: '{}' } : {}),
      })
      assert.equal(r.status, 200)
      assert.equal(((await r.json()) as any).handled_by, 'express')
    }
    assert.equal(expressReceived.length, expressBefore + 2)
  }

  // =========================================================================
  // 5. Protected payment / Woo raw stream passthrough & FASTIFY_COPROCESS_ENABLED=false kill switch
  // =========================================================================
  {
    const rawPayXml = '<response><order_number>900001</order_number><raw>exact-bytes</raw></response>'
    const oceanRes = await fetch(`${base}/webhooks/oceanpayment`, {
      method: 'POST',
      headers: { 'content-type': 'application/xml' },
      body: rawPayXml,
    })
    assert.equal(oceanRes.status, 200)
    const oceanJson = (await oceanRes.json()) as any
    assert.equal(oceanJson.handled_by, 'express')
    assert.equal(oceanJson.raw_text, rawPayXml)

    const wooBody = 'amount=199.00&currency=USD&note=raw+stream+preserved'
    const wooRes = await fetch(`${base}/wp-json/cus365d/v1/auto_create_order`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: wooBody,
    })
    assert.equal(wooRes.status, 200)
    const wooJson = (await wooRes.json()) as any
    assert.equal(wooJson.handled_by, 'express')
    assert.equal(wooJson.raw_text, wooBody)

    // Flip kill switch: FASTIFY_COPROCESS_ENABLED=false -> 100% instant fallback to Express!
    process.env.FASTIFY_COPROCESS_ENABLED = 'false'
    const fastifyBefore = fastifyHandled.length
    for (const [method, url] of [
      ['GET', '/admin/unified-orders'],
      ['GET', '/admin/marketing-hub/capabilities'],
      ['GET', '/admin/tracking/schema'],
      ['POST', '/store/tracking/behavior'],
      ['POST', '/webhooks/tracking/crm-inquiry'],
      ['GET', '/admin/catalog-cli/banners'],
      ['POST', '/admin/catalog-cli/banners/media/prepare'],
      ['GET', '/admin/order-media/pds-logs'],
    ] as const) {
      const r = await fetch(`${base}${url}`, {
        method,
        ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: '{}' } : {}),
      })
      assert.equal(r.status, 200)
      assert.equal(((await r.json()) as any).handled_by, 'express')
    }
    assert.equal(fastifyHandled.length, fastifyBefore, 'Fastify must handle 0 requests when disabled')
  }
})
