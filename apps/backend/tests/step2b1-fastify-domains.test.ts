import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, relative, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import express from 'express'
import Fastify from 'fastify'
import { Pool } from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { GracefulShutdownServer } from '@medusajs/framework/utils'
import { closeSharedPools } from '../src/db/pool'
import { resetGracefulShutdownForTests } from '../src/lib/graceful-shutdown'
import { previewCache } from '../src/lib/storefront-preview-redis'
import { sealTracking } from '../src/lib/tracking/envelope'
import { sha256 } from '../src/modules/payment-shared/security'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { iamConfig } from '../src/modules/staff-iam/config'
import { randomToken, seal } from '../src/modules/staff-iam/sessions'
import {
  WOO_COMPAT_PLUGIN_MANIFEST,
  getWooCompatStatus,
  isWooCompatCreateEnabled,
  isWooMobileEnabled,
} from '../src/plugins/woo-compat'
import { installFastifyCoprocess } from '../src/server/core/coprocess'
import { appendSetCookie, createExpressResponse } from '../src/server/core/express-bridge'
import { PUBLISHABLE_KEY_HEADER } from '../src/server/core/publishable-key'
import {
  FASTIFY_COPROCESS_ROUTES,
  STEP2B1_FASTIFY_ROUTES,
} from '../src/server/core/routes-manifest'
import { PREVIEW_HEADERS, type StaffAuditLog } from '../src/shared/contracts'

const BACKEND_ROOT = resolve(__dirname, '..')
const REPO_ROOT = resolve(BACKEND_ROOT, '..', '..')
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

async function createStep2B1PgFixture(t: TestContext) {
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

    CREATE TABLE customer (
      id text PRIMARY KEY,
      email text NULL,
      first_name text NULL,
      last_name text NULL,
      company_name text NULL,
      phone text NULL,
      has_account boolean NOT NULL DEFAULT false,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz NULL
    );

    CREATE TABLE "order" (
      id text PRIMARY KEY,
      display_id int NULL,
      customer_id text NULL,
      email text NULL,
      status text NOT NULL DEFAULT 'pending',
      is_draft_order boolean NOT NULL DEFAULT false,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz NULL
    );

    CREATE TABLE d4u_flow_customer_email (
      id text PRIMARY KEY,
      flow_cus_id text NOT NULL,
      email_normalized text NOT NULL,
      email_status text NOT NULL DEFAULT 'active',
      linked_customer_id text NULL,
      crm_id text NULL
    );

    CREATE TABLE d4u_flow_customer_staging (
      flow_cus_id text PRIMARY KEY,
      crm_id text NULL
    );

    CREATE TABLE d4u_flow_order_staging (
      id text PRIMARY KEY,
      flow_email_normalized text NULL,
      audit_bucket text NULL,
      link_source text NULL,
      linked_customer_id text NULL,
      flow_cus_id text NULL,
      issue_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_order_source (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      source_system text NOT NULL,
      source_key text NOT NULL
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

    CREATE TABLE d4u_staff_iam_console_handoff (
      code_hash text PRIMARY KEY,
      sid_enc text NOT NULL,
      console_tx_hash text NOT NULL,
      return_to text NOT NULL,
      max_age_ms bigint NOT NULL,
      consumed_at timestamptz NULL,
      expires_at timestamptz NOT NULL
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

    CREATE TABLE d4u_comms_channel_config (
      config_key text PRIMARY KEY,
      config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      encrypted_secrets text NULL,
      version int NOT NULL DEFAULT 1,
      updated_by text NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_comms_template (
      channel text NOT NULL,
      template_key text NOT NULL,
      enabled boolean NOT NULL DEFAULT true,
      subject text NULL,
      body text NOT NULL,
      version int NOT NULL DEFAULT 1,
      updated_by text NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (channel, template_key)
    );

    CREATE TABLE d4u_comms_delivery_log (
      id uuid PRIMARY KEY,
      channel text NOT NULL,
      template_key text NOT NULL,
      recipient text NOT NULL,
      recipient_masked text NOT NULL,
      order_no text NULL,
      provider text NOT NULL,
      provider_message_id text NULL,
      status text NOT NULL,
      error_code text NULL,
      error_message text NULL,
      segment_count int NULL,
      is_test boolean NOT NULL DEFAULT false,
      idempotency_key text UNIQUE,
      meta_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_comms_sms_suppression (
      phone_e164 text PRIMARY KEY,
      reason text NOT NULL,
      source text NOT NULL,
      note text NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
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
      source text NOT NULL DEFAULT 'manual',
      snapshot_at timestamptz NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_customer_merge_log (
      id text PRIMARY KEY,
      request_id text NOT NULL,
      from_customer_no text NOT NULL,
      to_customer_no text NOT NULL,
      actor_id text NOT NULL,
      reason text NOT NULL,
      evidence_ref text NULL,
      moved_identities_count int NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_content_record (
      id text PRIMARY KEY,
      key text NOT NULL,
      payload jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz NULL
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
      line_items jsonb NOT NULL DEFAULT '[]'::jsonb,
      preview_url text NULL,
      is_test boolean NOT NULL DEFAULT false,
      detail_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      deleted_at timestamptz NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_customer_auth_identity (
      id text PRIMARY KEY,
      customer_id text NULL,
      email_normalized text NULL,
      email_verified boolean NOT NULL DEFAULT false,
      deleted_at timestamptz NULL
    );

    CREATE TABLE auth_identity (
      id text PRIMARY KEY,
      app_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      deleted_at timestamptz NULL
    );

    CREATE TABLE provider_identity (
      id text PRIMARY KEY,
      auth_identity_id text NULL,
      provider text NOT NULL,
      entity_id text NOT NULL,
      deleted_at timestamptz NULL
    );

    CREATE TABLE d4u_order_stage_media (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      media_url text NOT NULL,
      is_visible boolean NOT NULL DEFAULT true
    );

    CREATE TABLE d4u_custom_order (
      id text PRIMARY KEY,
      order_no text NOT NULL,
      customer_id text NOT NULL,
      customer_email text NOT NULL,
      medusa_order_id text NULL,
      source text NOT NULL DEFAULT 'admin_workbench',
      promoted_at timestamptz NULL,
      status text NOT NULL DEFAULT 'active',
      current_stage text NOT NULL DEFAULT 'sketch',
      title text NOT NULL DEFAULT 'Custom Ring',
      sku text NOT NULL DEFAULT 'CUSTOM-RING',
      currency_code text NOT NULL DEFAULT 'usd',
      product_total_cents bigint NOT NULL DEFAULT 10000,
      shipping_fee_cents bigint NOT NULL DEFAULT 0,
      total_paid_cents bigint NOT NULL DEFAULT 0,
      version int NOT NULL DEFAULT 1,
      deleted_at timestamptz NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_custom_stage_artifact (
      id text PRIMARY KEY,
      custom_order_id text NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      deleted_at timestamptz NULL
    );

    CREATE TABLE d4u_order_progress_link (
      id text PRIMARY KEY,
      token_hash text NOT NULL UNIQUE,
      customer_id text NULL,
      customer_email text NULL,
      customer_no text NULL,
      crm_id text NULL,
      currency_code text NOT NULL DEFAULT 'usd',
      short_code text NULL,
      short_url text NULL,
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz NULL,
      created_by text NOT NULL DEFAULT 'staff',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_order_progress_link_item (
      id text PRIMARY KEY,
      link_id text NOT NULL,
      order_id text NOT NULL,
      order_no text NOT NULL,
      paid_at_issue bigint NOT NULL DEFAULT 0,
      focus_stage text NULL,
      milestone_label text NULL,
      next_amount_cents int NOT NULL DEFAULT 0,
      issued_amount_cents int NULL,
      card_paid_cents bigint NULL,
      sort_order int NOT NULL DEFAULT 0,
      confirmed_at timestamptz NULL,
      paid_at timestamptz NULL,
      payment_card_id text NULL,
      payment_card_token text NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE d4u_custom_payment_card (
      id text PRIMARY KEY,
      status text NOT NULL DEFAULT 'open',
      access_token text NULL,
      expires_at timestamptz NULL,
      paid_at timestamptz NULL,
      provider_payment_id text NULL,
      deleted_at timestamptz NULL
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

test('Step 2B-1 static architecture guards: 0 @medusajs/* in server/**, namespace isolation, P0 Woo one-way boundary, and fallback completeness', () => {
  const serverFiles = collectTsFiles(join(SRC_ROOT, 'server'))
  assert.ok(serverFiles.length >= 14, `Expected >= 14 files in src/server, got ${serverFiles.length}`)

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

  // Namespace isolation: store <-> admin must never cross-import; auth/internal/webhooks never import store/admin.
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

  // Full-repo one-way P0 Woo/CRM plugin boundary across server/**, modules/**, and non-woocommerce lib/**.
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

  // Verify P0 Woo/CRM plugin manifest assets exist and feature-flag readers work cleanly.
  assert.equal(existsSync(join(BACKEND_ROOT, 'src/plugins/woo-compat/README.md')), true)
  assert.equal(existsSync(join(BACKEND_ROOT, 'src/plugins/woo-compat/index.ts')), true)
  assert.equal(existsSync(join(REPO_ROOT, WOO_COMPAT_PLUGIN_MANIFEST.nginxInclude)), true)
  for (const dir of WOO_COMPAT_PLUGIN_MANIFEST.directories) {
    assert.equal(existsSync(join(REPO_ROOT, dir)), true, `Missing Woo compat directory: ${dir}`)
  }
  for (const libPath of WOO_COMPAT_PLUGIN_MANIFEST.compatLibraries) {
    assert.equal(existsSync(join(REPO_ROOT, libPath)), true, `Missing Woo compat library: ${libPath}`)
  }
  assert.equal(isWooMobileEnabled({ WOO_MOBILE_ENABLED: 'true' }), true)
  assert.equal(isWooMobileEnabled({ WOO_MOBILE_ENABLED: 'false' }), false)
  assert.equal(isWooCompatCreateEnabled({ WOO_COMPAT_CREATE_ENABLED: 'true' }), true)
  assert.equal(isWooCompatCreateEnabled({}), false)
  assert.deepEqual(
    getWooCompatStatus({ WOO_MOBILE_ENABLED: 'true', WOO_COMPAT_CREATE_ENABLED: 'false' }),
    { wooMobileEnabled: true, crmCreateEnabled: false },
  )

  // Protected Medusa-coupled Woo writes, payment & Medusa-scope routes must NEVER be registered in FASTIFY_COPROCESS_ROUTES.
  const forbiddenPatterns = [
    /^\/wp-json\/cus365d\/v1\/auto_create_order$/,
    /^\/webhooks\/oceanpayment/,
    /^\/hooks\/payment/,
    /^\/store\/track\/confirm$/,
    /^\/store\/customers\/me\/active-cart$/,
  ]
  for (const entry of FASTIFY_COPROCESS_ROUTES) {
    for (const pattern of forbiddenPatterns) {
      assert.doesNotMatch(
        entry.pattern,
        pattern,
        `Protected/Medusa-coupled route must stay on Express: ${entry.pattern}`,
      )
    }
    if (entry.pattern === '/wp-json/wc/v3/orders' || entry.pattern === '/wp-json/wc/v3/orders/:id') {
      assert.deepEqual(entry.methods, ['GET'], `Woo order writes must stay on Express: ${entry.pattern}`)
    }
  }
  // Step 4B adds both issuers while the original GET remains in Step 2B-1.
  for (const path of ['/internal/order-progress-links', '/admin/order-progress', '/admin/order-progress-links']) {
    assert.ok(FASTIFY_COPROCESS_ROUTES.some(r => r.pattern === path && r.methods.includes('POST')))
  }

  // Every migrated Step 2B-1 route must still have its Express src/api/**/route.ts fallback intact.
  const toFallbackRouteFile = (pattern: string) => {
    const segments = pattern
      .replace(/^\/+/, '')
      .split('/')
      .map(seg => (seg.startsWith(':') ? `[${seg.slice(1)}]` : seg))
    return join(SRC_ROOT, 'api', ...segments, 'route.ts')
  }
  for (const entry of STEP2B1_FASTIFY_ROUTES) {
    const fallbackFile = toFallbackRouteFile(entry.pattern)
    assert.equal(
      existsSync(fallbackFile),
      true,
      `Express fallback route missing for ${entry.pattern}: ${fallbackFile}`,
    )
  }
})

test('express-bridge multi Set-Cookie: cookie(), clearCookie(), and setHeader("Set-Cookie") preserve all cookies without overwrite or duplication', async t => {
  const app = Fastify({ logger: false })
  t.after(async () => {
    await app.close()
  })

  app.get('/multi-cookie', async (_request, reply) => {
    const res = createExpressResponse(reply)
    res.cookie('d4u_staff_iam_sid', 'sid-val-1', { httpOnly: true, sameSite: 'lax', path: '/' })
    res.clearCookie('d4u_staff_iam_tx', { httpOnly: true, sameSite: 'lax', path: '/' })
    res.setHeader('Set-Cookie', 'custom_a=alpha; Path=/')
    res.setHeader('Set-Cookie', ['custom_b=beta; Path=/', 'custom_c=gamma; Path=/'])
    appendSetCookie(reply, 'custom_d=delta; Path=/')
    res.json({ ok: true })
  })

  await app.listen({ host: '127.0.0.1', port: 0 })
  const addr = app.server.address() as AddressInfo
  const response = await fetch(`http://127.0.0.1:${addr.port}/multi-cookie`)
  assert.equal(response.status, 200)
  const setCookies = response.headers.getSetCookie()
  assert.equal(setCookies.length, 6, `Expected 6 distinct Set-Cookie headers, got ${JSON.stringify(setCookies)}`)
  assert.match(setCookies[0], /^d4u_staff_iam_sid=sid-val-1; Path=\/; HttpOnly; SameSite=Lax$/)
  assert.match(setCookies[1], /^d4u_staff_iam_tx=; Path=\/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax$/)
  assert.equal(setCookies[2], 'custom_a=alpha; Path=/')
  assert.equal(setCookies[3], 'custom_b=beta; Path=/')
  assert.equal(setCookies[4], 'custom_c=gamma; Path=/')
  assert.equal(setCookies[5], 'custom_d=delta; Path=/')
})

test('real http.Server Step 2B-1 coprocess: all migrated namespaces, rawBody HMAC/Ed25519, multi-cookie logout, RBAC, CRM guard, passthrough, and kill switch', async t => {
  resetGracefulShutdownForTests()
  await closeSharedPools()
  t.after(async () => {
    resetGracefulShutdownForTests()
    await closeSharedPools()
  })

  const pglite = await createStep2B1PgFixture(t)
  const dbUrl = 'postgres://step2b1-fastify-domains-test/db'

  const secretKey = randomToken()
  const cookieSecret = randomToken()
  const jwtSecret = randomToken()
  const revokeSecret = Buffer.from('step2b1-iam-revoke-secret-32-bytes!').toString('base64url')
  const trackingEncKey = Buffer.alloc(32, 0x42).toString('base64')
  const crmWebhookSecret = 'crm-comms-webhook-secret-step2b1'
  const previewInternalSecret = 'preview-internal-secret-step2b1'
  const consoleBffSecret = randomToken()
  const croperSyncToken = 'croper-sync-token-step2b1'
  const progressLinkToken = 'progress-link-token-step2b1'

  // Generate a real Ed25519 keypair for Telnyx rawBody webhook signature verification.
  const { publicKey: telnyxPub, privateKey: telnyxPriv } = generateKeyPairSync('ed25519')
  const telnyxSpkiDer = telnyxPub.export({ type: 'spki', format: 'der' }) as Buffer
  const telnyxRawPubBase64 = telnyxSpkiDer.subarray(-32).toString('base64')

  setEnv(t, {
    DATABASE_URL: dbUrl,
    FASTIFY_COPROCESS_ENABLED: 'true',
    STORE_CORS: 'https://shop.365d4u.com',
    ADMIN_CORS: 'https://admin.365d4u.com',
    AUTH_CORS: 'https://console.365d4u.test',
    CRM_INTEGRATION_ENABLED: 'true',
    CRM_INTEGRATION_SECRET: 'crm-secret-step2b1-test',
    STAFF_IAM_ENABLED: 'true',
    STAFF_ACCESS_ENABLED: 'true',
    STAFF_CONSOLE_ORIGIN: 'https://console.365d4u.test',
    STAFF_CONSOLE_BASE_PATH: '',
    STAFF_CONSOLE_BFF_SECRET: consoleBffSecret,
    STAFF_IAM_UPSTREAM_APP_ID: 'app-step2b1',
    STAFF_IAM_REVOKE_SECRET: revokeSecret,
    IAM_ISSUER: 'https://iam.365d4u.test',
    IAM_CLIENT_ID: 'client-step2b1',
    IAM_CLIENT_SECRET: randomToken(),
    IAM_SCOPES: 'openid profile',
    IAM_RESOURCE: 'https://api.365d4u.test/resource',
    IAM_INTERNAL_RESOURCE: 'https://api.365d4u.test/internal',
    IAM_REDIRECT_URI: 'https://api.365d4u.test/auth/staff/iam/callback',
    STAFF_IAM_TOKEN_ENCRYPTION_KEY: secretKey,
    TRACKING_CONFIG_ENCRYPTION_KEY: trackingEncKey,
    STOREFRONT_PREVIEW_INTERNAL_SECRET: previewInternalSecret,
    CROPER_STAGE_MEDIA_SYNC_TOKEN: croperSyncToken,
    ORDER_PROGRESS_LINK_TOKEN: progressLinkToken,
    JWT_SECRET: jwtSecret,
    COOKIE_SECRET: cookieSecret,
  })

  const cfg = iamConfig()
  const superSid = randomToken()
  const logoutSid = randomToken()
  const limitedSid = randomToken()
  const handoffCode = randomToken()
  const consoleTx = 'a'.repeat(40)

  const smsSecretsEnc = sealTracking('comms/sms_channel/v1', {
    crm_webhook_secret: crmWebhookSecret,
    webhook_secret: telnyxRawPubBase64,
  })

  await pglite.exec(`
    INSERT INTO api_key(id, token, type, revoked_at) VALUES
      ('apk_ok', 'pk_live_2b1', 'publishable', NULL);
    INSERT INTO publishable_api_key_sales_channel(id, publishable_key_id, sales_channel_id)
      VALUES ('pksc_2b1', 'apk_ok', 'sc_main');

    INSERT INTO "user"(id, email) VALUES
      ('user_super', 'super@365d4u.test'),
      ('user_limited', 'limited@365d4u.test');

    INSERT INTO customer(id, email, first_name, last_name, has_account) VALUES
      ('cus_2b1_1', 'buyer@example.test', 'Jane', 'Doe', true);

    INSERT INTO d4u_customer_profile(customer_no, display_name, status, primary_medusa_customer_id) VALUES
      ('CUS0001', 'Jane Doe', 'active', 'cus_2b1_1');
    INSERT INTO d4u_customer_identity(id, customer_no, email_normalized, medusa_customer_id, status, is_primary) VALUES
      ('CID_0001', 'CUS0001', 'buyer@example.test', 'cus_2b1_1', 'active', true);

    INSERT INTO d4u_staff_directory_state(upstream_provider, upstream_app_id, revision, directory_fresh, last_synced_at, last_trusted_at)
      VALUES ('feishu', 'app-step2b1', 'rev-2b1', true, now(), now());
    INSERT INTO d4u_staff_directory_department(id, upstream_provider, upstream_app_id, name, direct_member_count, total_member_count)
      VALUES ('dept_ops', 'feishu', 'app-step2b1', 'Operations', 2, 2);
    INSERT INTO d4u_staff_directory_employee(upstream_provider, upstream_app_id, open_id, name, listed, departed, memberships_known) VALUES
      ('feishu', 'app-step2b1', 'open_super', 'Super Admin', true, false, true),
      ('feishu', 'app-step2b1', 'open_limited', 'Limited Staff', true, false, true);
    INSERT INTO d4u_staff_directory_membership(upstream_provider, upstream_app_id, open_id, department_id) VALUES
      ('feishu', 'app-step2b1', 'open_super', 'dept_ops'),
      ('feishu', 'app-step2b1', 'open_limited', 'dept_ops');
    INSERT INTO d4u_staff_direct_grant(upstream_provider, upstream_app_id, open_id, is_super_admin, permissions) VALUES
      ('feishu', 'app-step2b1', 'open_super', true, ARRAY[]::text[]),
      ('feishu', 'app-step2b1', 'open_limited', false, ARRAY['reviews']::text[]);
    INSERT INTO d4u_staff_iam_binding(id, issuer, subject, user_id, upstream_provider, upstream_app_id, upstream_subject, display_name) VALUES
      ('bind_super', '${cfg.issuer}', 'sub_super', 'user_super', 'feishu', 'app-step2b1', 'open_super', 'Super Admin'),
      ('bind_limited', '${cfg.issuer}', 'sub_limited', 'user_limited', 'feishu', 'app-step2b1', 'open_limited', 'Limited Staff');

    INSERT INTO d4u_order_progress_link(id, token_hash, customer_no, expires_at) VALUES
      ('opl_internal_1', '${sha256('pt_' + 'A'.repeat(43))}', 'CUS0001', now() + interval '30 days'),
      ('opl_admin_1', '${sha256('pt_' + 'B'.repeat(43))}', 'CUS0001', now() + interval '30 days');
    INSERT INTO d4u_order_progress_queue(order_id, customer_no, notify_bucket, status) VALUES
      ('ord_queue_1', 'CUS0001', 'cad', 'pending');
  `)

  await pglite.query(
    `INSERT INTO d4u_comms_channel_config(config_key, config_json, encrypted_secrets) VALUES
      ('sms_channel', $1::jsonb, $2)`,
    [JSON.stringify({ webhook_enabled: true, provider_mode: 'crm_gateway' }), smsSecretsEnc],
  )

  await pglite.query(
    `INSERT INTO d4u_staff_iam_session(
      id, session_token_hash, issuer, subject, iam_session_id, client_id, user_id, access_token_enc, scopes_json, expires_at
    ) VALUES
      ('sess_super', $1, $2, 'sub_super', 'iam_super', $3, 'user_super', $4, '[]'::jsonb, now() + interval '1 hour'),
      ('sess_logout', $5, $2, 'sub_super', 'iam_logout', $3, 'user_super', $6, '[]'::jsonb, now() + interval '1 hour'),
      ('sess_limited', $7, $2, 'sub_limited', 'iam_limited', $3, 'user_limited', $8, '[]'::jsonb, now() + interval '1 hour')`,
    [
      sha256(superSid),
      cfg.issuer,
      cfg.clientId,
      seal(cfg.key, 'session:sess_super', 'user_super'),
      sha256(logoutSid),
      seal(cfg.key, 'session:sess_logout', 'user_super'),
      sha256(limitedSid),
      seal(cfg.key, 'session:sess_limited', 'user_limited'),
    ],
  )

  await pglite.query(
    `INSERT INTO d4u_staff_iam_console_handoff(
      code_hash, sid_enc, console_tx_hash, return_to, max_age_ms, expires_at
    ) VALUES ($1, $2, $3, '/orders', 3600000, now() + interval '30 seconds')`,
    [
      sha256(handoffCode),
      seal(cfg.key, 'console-handoff:' + sha256(handoffCode), superSid),
      sha256(consoleTx),
    ],
  )

  const auditLogs: StaffAuditLog[] = []
  t.mock.method(auditQueue, 'add', (row: StaffAuditLog) => {
    auditLogs.push(row)
  })

  // In-memory previewCache mock (previewCache requires REDIS_URL outside unit tests).
  const previewStore = new Map<string, string>()
  t.mock.method(previewCache, 'rateAllowed', async () => true)
  t.mock.method(previewCache, 'save', async (key: string, record: object) => {
    previewStore.set(key, JSON.stringify(record))
  })
  t.mock.method(previewCache, 'consume', async (key: string) => {
    const val = previewStore.get(key) ?? null
    previewStore.delete(key)
    return val
  })
  t.mock.method(previewCache, 'read', async (key: string) => previewStore.get(key) ?? null)

  const fastifyHandled: Array<{ method: string; url: string; route: string }> = []
  const expressReceived: Array<{
    method: string
    originalUrl: string
    xff: string | string[] | undefined
    rawBodyText: string
  }> = []

  const installed = installFastifyCoprocess({
    force: true,
    once: true,
    registerShutdown: true,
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
        xff: req.headers['x-forwarded-for'],
        rawBodyText: raw.toString('utf8'),
      })
      res.status(200).json({
        handled_by: 'express',
        method: req.method,
        originalUrl: req.originalUrl,
        xff: req.headers['x-forwarded-for'] ?? null,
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

  // --- 1. Auth namespace: /auth/staff/iam/* ---
  {
    const configRes = await fetch(`${base}/auth/staff/iam/config`, {
      headers: { origin: 'https://console.365d4u.test' },
    })
    assert.equal(configRes.status, 200)
    assert.equal(configRes.headers.get('cache-control'), 'private, no-store')
    assert.equal(configRes.headers.get('access-control-allow-origin'), 'https://console.365d4u.test')
    const cfgBody = (await configRes.json()) as any
    assert.equal(cfgBody.enabled, true)
    assert.equal(cfgBody.console_iam_enabled, true)

    // OPTIONS CORS preflight on /auth/staff/iam/logout
    const preflight = await fetch(`${base}/auth/staff/iam/logout`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://console.365d4u.test',
        'access-control-request-method': 'POST',
      },
    })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://console.365d4u.test')

    // Multi-cookie logout clears SID, TX, and connect.sid as 3 distinct Set-Cookie headers!
    const logoutRes = await fetch(`${base}/auth/staff/iam/logout`, {
      method: 'POST',
      headers: {
        origin: 'https://api.365d4u.test',
        cookie: `d4u_staff_iam_sid=${logoutSid}`,
      },
    })
    assert.equal(logoutRes.status, 200)
    assert.deepEqual(await logoutRes.json(), { ok: true, end_session_url: null })
    const cleared = logoutRes.headers.getSetCookie()
    assert.equal(cleared.length, 3, `Expected 3 Set-Cookie clear headers, got ${JSON.stringify(cleared)}`)
    assert.match(cleared[0], /^d4u_staff_iam_sid=;/)
    assert.match(cleared[1], /^d4u_staff_iam_tx=;/)
    assert.match(cleared[2], /^connect\.sid=;/)
    const revokedRow = await pglite.query(
      `SELECT 1 FROM d4u_staff_iam_revoked_session WHERE iam_session_id = 'iam_logout'`,
    )
    assert.equal(revokedRow.rows.length, 1)

    // Logout from wrong origin -> 403
    const badOriginLogout = await fetch(`${base}/auth/staff/iam/logout`, {
      method: 'POST',
      headers: { origin: 'https://evil.invalid' },
    })
    assert.equal(badOriginLogout.status, 403)

    // Console handoff exchange
    const noSecretExchange = await fetch(`${base}/auth/staff/iam/console/exchange`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: handoffCode, console_tx: consoleTx }),
    })
    assert.equal(noSecretExchange.status, 401)

    const okExchange = await fetch(`${base}/auth/staff/iam/console/exchange`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-d4u-console-bff-secret': consoleBffSecret,
      },
      body: JSON.stringify({ code: handoffCode, console_tx: consoleTx }),
    })
    assert.equal(okExchange.status, 200)
    const exchangeBody = (await okExchange.json()) as any
    assert.equal(exchangeBody.sid, superSid)
    assert.equal(exchangeBody.return_to, '/orders')

    // CLI start -> poll -> logout
    const cliStart = await fetch(`${base}/auth/staff/iam/cli/start`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-d4u-cli-version': '9.9.9',
      },
      body: '{}',
    })
    assert.equal(cliStart.status, 200)
    const started = (await cliStart.json()) as { poll_id: string; poll_secret: string; authorize_url: string }
    assert.match(started.authorize_url, /client=cli&cli_tx=/)

    const cliPoll = await fetch(`${base}/auth/staff/iam/cli/poll`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-d4u-cli-version': '9.9.9',
      },
      body: JSON.stringify({ poll_id: started.poll_id, poll_secret: started.poll_secret }),
    })
    assert.equal(cliPoll.status, 200)
    assert.deepEqual(await cliPoll.json(), { status: 'pending' })

    const cliLogoutUnauth = await fetch(`${base}/auth/staff/iam/cli/logout`, { method: 'POST' })
    assert.equal(cliLogoutUnauth.status, 401)

    // Invalid client on /auth/staff/iam/start -> 400
    const badStart = await fetch(`${base}/auth/staff/iam/start?client=unknown`)
    assert.equal(badStart.status, 400)
    assert.equal((await badStart.json() as any).code, 'INVALID_CLIENT')

    // CRM key blocked on auth namespace
    const crmAuth = await fetch(`${base}/auth/staff/iam/config`, {
      headers: { 'x-d4u-integration-key': 'crm-secret-step2b1-test' },
    })
    assert.equal(crmAuth.status, 403)
    assert.equal((await crmAuth.json() as any).code, 'CRM_SCOPE_FORBIDDEN')

    // Missing transaction cookie is rejected by the Step 4B callback.
    const callbackRes = await fetch(`${base}/auth/staff/iam/callback?state=s1&code=c1`, { redirect: 'manual' })
    assert.equal(callbackRes.status, 302)
    assert.match(callbackRes.headers.get('location')!, /iam_error=invalid_state$/)
  }

  // --- 2. Internal: /api/internal/iam/session-revoked (rawBody Buffer HMAC) ---
  {
    const nowSec = String(Math.floor(Date.now() / 1000))
    // Intentionally non-canonical whitespace to prove exact wire bytes are signed & preserved.
    const wireBody = `{  "issuer" : "${cfg.issuer}" ,  "sessionId" : "iam_push_2b1"  }`
    const sig = createHmac('sha256', Buffer.from(revokeSecret, 'base64url'))
      .update('365d4u/iam/session-revocation/v1\nPOST\n/api/internal/iam/session-revoked\n')
      .update(`${cfg.appOrigin}\n${nowSec}\n`)
      .update(Buffer.from(wireBody, 'utf8'))
      .digest('hex')

    const badSig = await fetch(`${base}/api/internal/iam/session-revoked`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-iam-revocation-time': nowSec,
        'x-iam-revocation-signature': '0'.repeat(64),
      },
      body: wireBody,
    })
    assert.equal(badSig.status, 401)

    // Non-JSON Content-Type -> 401 (parity with express.raw({ type: 'application/json' }))
    const wrongCt = await fetch(`${base}/api/internal/iam/session-revoked`, {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
        'x-iam-revocation-time': nowSec,
        'x-iam-revocation-signature': sig,
      },
      body: wireBody,
    })
    assert.equal(wrongCt.status, 401)

    // >8 KiB payload -> 413
    const tooLarge = await fetch(`${base}/api/internal/iam/session-revoked`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(9000) }),
    })
    assert.equal(tooLarge.status, 413)

    // Valid rawBody HMAC -> 204 & tombstone recorded in PG
    const validRevoke = await fetch(`${base}/api/internal/iam/session-revoked`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-iam-revocation-time': nowSec,
        'x-iam-revocation-signature': sig,
      },
      body: wireBody,
    })
    assert.equal(validRevoke.status, 204)
    const tomb = await pglite.query<{ source: string }>(
      `SELECT source FROM d4u_staff_iam_revoked_session WHERE iam_session_id = 'iam_push_2b1'`,
    )
    assert.equal(tomb.rows[0]?.source, 'push')
  }

  // --- 3. Internal: /api/internal/storefront-preview/* + /admin/customer-tools/preview-codes ---
  {
    // Guard rejects missing internal secret
    const blockedPreview = await fetch(`${base}/api/internal/storefront-preview/custom-orders`)
    assert.equal(blockedPreview.status, 403)
    assert.deepEqual(await blockedPreview.json(), { code: 'READ_ONLY_PREVIEW_FORBIDDEN' })

    // Unauthenticated /admin/customer-tools/preview-codes -> 403 READ_ONLY_PREVIEW_FORBIDDEN
    const unauthIssue = await fetch(`${base}/admin/customer-tools/preview-codes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ customer_id: 'cus_2b1_1' }),
    })
    assert.equal(unauthIssue.status, 403)
    assert.deepEqual(await unauthIssue.json(), { code: 'READ_ONLY_PREVIEW_FORBIDDEN' })

    // Issue preview code as super admin -> exchange -> query pure PG custom-orders & chat-history!
    const issueRes = await fetch(`${base}/admin/customer-tools/preview-codes`, {
      method: 'POST',
      headers: {
        cookie: superCookie,
        origin: 'https://api.365d4u.test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ customer_id: 'cus_2b1_1' }),
    })
    assert.equal(issueRes.status, 200)
    const issued = (await issueRes.json()) as { code: string }
    assert.ok(issued.code.length > 20)

    const exchangeRes = await fetch(`${base}/api/internal/storefront-preview/exchange`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [PREVIEW_HEADERS.internal]: previewInternalSecret,
      },
      body: JSON.stringify({ code: issued.code }),
    })
    assert.equal(exchangeRes.status, 200)
    const exchanged = (await exchangeRes.json()) as { preview_token: string; view_id: string }

    const previewHeaders = {
      [PREVIEW_HEADERS.internal]: previewInternalSecret,
      [PREVIEW_HEADERS.session]: exchanged.preview_token,
      [PREVIEW_HEADERS.view]: exchanged.view_id,
    }

    // Pure PG snapshot reader enters BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY
    // with 0 req.scope and validates query inside reader.snapshot!
    const orderCenterInvalid = await fetch(
      `${base}/api/internal/storefront-preview/order-center/orders?order_kind=bogus`,
      { headers: previewHeaders },
    )
    assert.equal(orderCenterInvalid.status, 400)
    assert.deepEqual(await orderCenterInvalid.json(), { code: 'INVALID_ORDER_QUERY' })

    const customOrdersBadQuery = await fetch(
      `${base}/api/internal/storefront-preview/custom-orders?unsupported=1`,
      { headers: previewHeaders },
    )
    assert.equal(customOrdersBadQuery.status, 400)
    assert.deepEqual(await customOrdersBadQuery.json(), { code: 'INVALID_PREVIEW_REQUEST' })

    // Studio orders detail validation & unified orders feature gate (0 req.scope)
    const studioBadDetail = await fetch(
      `${base}/api/internal/storefront-preview/studio-orders/detail?order_no=!!!bad`,
      { headers: previewHeaders },
    )
    assert.equal(studioBadDetail.status, 400)
    assert.deepEqual(await studioBadDetail.json(), { code: 'INVALID_PREVIEW_REQUEST' })

    const unifiedDisabled = await fetch(`${base}/api/internal/storefront-preview/unified-orders`, {
      headers: previewHeaders,
    })
    assert.equal(unifiedDisabled.status, 404)
    assert.deepEqual(await unifiedDisabled.json(), { code: 'ORDER_MASTER_DISABLED' })

    // Chat history preview (unconfigured chat service returns clean empty_reason)
    const chatPreview = await fetch(`${base}/api/internal/storefront-preview/chat-history`, {
      headers: previewHeaders,
    })
    assert.equal(chatPreview.status, 200)
    assert.equal((await chatPreview.json() as any).empty_reason, 'chat_not_configured')

    // Chat media preview validates media query cleanly (unhijacked JSON error response)
    const chatMediaPreview = await fetch(
      `${base}/api/internal/storefront-preview/chat-history/media?key=crm/message/test.jpg`,
      { headers: previewHeaders },
    )
    assert.equal(chatMediaPreview.status, 400)
    assert.deepEqual(await chatMediaPreview.json(), { code: 'INVALID_PREVIEW_REQUEST' })

    // CRM key blocked on internal preview namespace
    const crmPreview = await fetch(`${base}/api/internal/storefront-preview/custom-orders`, {
      headers: {
        ...previewHeaders,
        'x-d4u-integration-key': 'crm-secret-step2b1-test',
      },
    })
    assert.equal(crmPreview.status, 403)
  }

  // --- 4. Internal: /internal/croper/stage-media/sync & /internal/order-progress-links/:id/revoke ---
  {
    const croperUnauth = await fetch(`${base}/internal/croper/stage-media/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(croperUnauth.status, 401)

    const croperNonJson = await fetch(`${base}/internal/croper/stage-media/sync`, {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
        'x-croper-sync-token': croperSyncToken,
      },
      body: 'not-json',
    })
    assert.equal(croperNonJson.status, 400)
    assert.deepEqual(await croperNonJson.json(), { ok: false })

    const revokeUnauth = await fetch(`${base}/internal/order-progress-links/opl_internal_1/revoke`, {
      method: 'POST',
    })
    assert.equal(revokeUnauth.status, 401)

    const revokeOk = await fetch(`${base}/internal/order-progress-links/opl_internal_1/revoke`, {
      method: 'POST',
      headers: { 'x-order-progress-token': progressLinkToken },
    })
    assert.equal(revokeOk.status, 200)
    const revokeBody = (await revokeOk.json()) as any
    assert.equal(revokeBody.id, 'opl_internal_1')
    assert.equal(revokeBody.short_link_revoked, false)

    const issueUnauth = await fetch(`${base}/internal/order-progress-links`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(issueUnauth.status, 401)
    assert.deepEqual(await issueUnauth.json(), { code: 'UNAUTHORIZED' })
  }

  // --- 5. Webhooks: /webhooks/comms/crm-status & /webhooks/comms/telnyx (rawBody HMAC + Ed25519) ---
  {
    const ts = String(Math.floor(Date.now() / 1000))
    const crmPayload = `{  "eventType" : "sms.opt_out" , "eventId" : "evt_2b1_1" , "provider" : "telnyx" , "phone" : "+14155550101" , "keyword" : "STOP" , "occurredAt" : "${new Date().toISOString()}"  }`
    const crmSig =
      'sha256=' +
      createHmac('sha256', crmWebhookSecret)
        .update(ts + '.')
        .update(Buffer.from(crmPayload, 'utf8'))
        .digest('hex')

    const crmBadSig = await fetch(`${base}/webhooks/comms/crm-status`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-d4u-timestamp': ts,
        'x-d4u-signature': 'sha256=' + '0'.repeat(64),
      },
      body: crmPayload,
    })
    assert.equal(crmBadSig.status, 401)
    assert.deepEqual(await crmBadSig.json(), { code: 'invalid_signature' })

    const crmOk = await fetch(`${base}/webhooks/comms/crm-status`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-d4u-timestamp': ts,
        'x-d4u-signature': crmSig,
      },
      body: crmPayload,
    })
    assert.equal(crmOk.status, 200)
    assert.deepEqual(await crmOk.json(), { ok: true })
    const supCrm = await pglite.query<{ reason: string }>(
      `SELECT reason FROM d4u_comms_sms_suppression WHERE phone_e164 = '+14155550101'`,
    )
    assert.equal(supCrm.rows[0]?.reason, 'stop')

    // Telnyx rawBody Ed25519 signature verification
    const telnyxPayload = `{ "data" : { "event_type" : "message.received" , "payload" : { "id" : "msg_2b1_1" , "text" : "STOP" , "from" : { "phone_number" : "+14155550102" } } } }`
    const telnyxSig = cryptoSign(
      null,
      Buffer.from(`${ts}|${telnyxPayload}`, 'utf8'),
      telnyxPriv,
    ).toString('base64')

    const telnyxBad = await fetch(`${base}/webhooks/comms/telnyx`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'telnyx-timestamp': ts,
        'telnyx-signature-ed25519': Buffer.alloc(64).toString('base64'),
      },
      body: telnyxPayload,
    })
    assert.equal(telnyxBad.status, 401)

    const telnyxOk = await fetch(`${base}/webhooks/comms/telnyx`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'telnyx-timestamp': ts,
        'telnyx-signature-ed25519': telnyxSig,
      },
      body: telnyxPayload,
    })
    assert.equal(telnyxOk.status, 200)
    assert.deepEqual(await telnyxOk.json(), { event: 'stop' })
    const supTelnyx = await pglite.query<{ source: string }>(
      `SELECT source FROM d4u_comms_sms_suppression WHERE phone_e164 = '+14155550102'`,
    )
    assert.equal(supTelnyx.rows[0]?.source, 'telnyx')

    // CRM integration key blocked on webhook namespace
    const crmKeyWebhook = await fetch(`${base}/webhooks/comms/crm-status`, {
      method: 'POST',
      headers: { 'x-d4u-integration-key': 'crm-secret-step2b1-test' },
      body: crmPayload,
    })
    assert.equal(crmKeyWebhook.status, 403)
  }

  // --- 6. Admin: /admin/staff-access/* ---
  {
    assert.equal((await fetch(`${base}/admin/staff-access/me`)).status, 401)
    assert.equal(
      (await fetch(`${base}/admin/staff-access/roles`, { headers: { cookie: limitedCookie } })).status,
      403,
    )
    // Limited active staff can still inspect /admin/staff-access/me
    const limitedMe = await fetch(`${base}/admin/staff-access/me`, {
      headers: { cookie: limitedCookie },
    })
    assert.equal(limitedMe.status, 200)
    const limitedMeBody = (await limitedMe.json()) as any
    assert.equal(limitedMeBody.grant.enabled, true)
    assert.equal(limitedMeBody.grant.super_admin, false)

    // Super admin reads directory, employees, roles
    const dirRes = await fetch(`${base}/admin/staff-access/directory`, {
      headers: { cookie: superCookie },
    })
    assert.equal(dirRes.status, 200)
    assert.equal((await dirRes.json() as any).revision, 'rev-2b1.fresh')

    const rolesRes = await fetch(`${base}/admin/staff-access/roles`, {
      headers: { cookie: superCookie },
    })
    assert.equal(rolesRes.status, 200)
    assert.ok(Array.isArray((await rolesRes.json() as any).permissionCodes))
  }

  // --- 7. Admin: /admin/comms/* ---
  {
    assert.equal((await fetch(`${base}/admin/comms/overview`)).status, 401)
    assert.equal(
      (await fetch(`${base}/admin/comms/overview`, { headers: { cookie: limitedCookie } })).status,
      403,
    )
    assert.equal(
      (await fetch(`${base}/admin/comms/overview`, {
        headers: { 'x-d4u-integration-key': 'crm-secret-step2b1-test' },
      })).status,
      403,
    )

    const overviewRes = await fetch(`${base}/admin/comms/overview`, {
      headers: { cookie: superCookie },
    })
    assert.equal(overviewRes.status, 200)
    const overviewBody = (await overviewRes.json()) as any
    assert.equal(overviewBody.suppression_count, 2)

    const addSup = await fetch(`${base}/admin/comms/sms-suppressions`, {
      method: 'POST',
      headers: {
        cookie: superCookie,
        origin: 'https://api.365d4u.test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ phone_e164: '+14155550199', note: 'manual block' }),
    })
    assert.equal(addSup.status, 200)

    const delSup = await fetch(`${base}/admin/comms/sms-suppressions/${encodeURIComponent('+14155550199')}`, {
      method: 'DELETE',
      headers: {
        cookie: superCookie,
        origin: 'https://api.365d4u.test',
      },
    })
    assert.equal(delSup.status, 200)
  }

  // --- 8. Admin: /admin/customer-profiles/* & /admin/customer-tools/search ---
  {
    const unauthProfiles = await fetch(`${base}/admin/customer-profiles`)
    assert.equal(unauthProfiles.status, 401)
    assert.deepEqual(await unauthProfiles.json(), { code: 'IAM_LOGIN_REQUIRED' })
    assert.equal(unauthProfiles.headers.get('cache-control'), 'private, no-store, max-age=0')

    assert.equal(
      (await fetch(`${base}/admin/customer-profiles`, { headers: { cookie: limitedCookie } })).status,
      403,
    )

    const profilesRes = await fetch(`${base}/admin/customer-profiles`, {
      headers: { cookie: superCookie },
    })
    assert.equal(profilesRes.status, 200)
    const profilesBody = (await profilesRes.json()) as any
    assert.equal(profilesBody.count, 1)
    assert.equal(profilesBody.profiles[0].customer_no, 'CUS0001')

    const searchRes = await fetch(`${base}/admin/customer-tools/search?q=buyer`, {
      headers: { cookie: superCookie },
    })
    assert.equal(searchRes.status, 200)
    const searchBody = (await searchRes.json()) as any
    assert.equal(searchBody.count, 1)
    assert.equal(searchBody.customers[0].id, 'cus_2b1_1')
  }

  // --- 9. Admin: /admin/order-progress* (pure PG reads and writes) ---
  {
    assert.equal((await fetch(`${base}/admin/order-progress-links`)).status, 401)
    assert.equal(
      (await fetch(`${base}/admin/order-progress-links`, { headers: { cookie: limitedCookie } })).status,
      403,
    )

    const listLinks = await fetch(`${base}/admin/order-progress-links`, {
      headers: { cookie: superCookie },
    })
    assert.equal(listLinks.status, 200)

    const queueRes = await fetch(`${base}/admin/order-progress-queue`, {
      headers: { cookie: superCookie },
    })
    assert.equal(queueRes.status, 200)

    const dismissRes = await fetch(`${base}/admin/order-progress-queue/ord_queue_1/dismiss`, {
      method: 'POST',
      headers: {
        cookie: superCookie,
        origin: 'https://api.365d4u.test',
      },
    })
    assert.equal(dismissRes.status, 200)
    assert.deepEqual(await dismissRes.json(), { order_id: 'ord_queue_1', queue_status: 'dismissed' })

    const revokeAdminRes = await fetch(`${base}/admin/order-progress-links/opl_admin_1/revoke`, {
      method: 'POST',
      headers: {
        cookie: superCookie,
        origin: 'https://api.365d4u.test',
      },
    })
    assert.equal(revokeAdminRes.status, 200)
    assert.equal((await revokeAdminRes.json() as any).id, 'opl_admin_1')

    // Both Step 4B writes inherit Admin IAM.
    const postProgress = await fetch(`${base}/admin/order-progress`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(postProgress.status, 401)

    const postLinks = await fetch(`${base}/admin/order-progress-links`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(postLinks.status, 401)
  }

  // --- 10. Admin: /admin/r2-media-upload/* & /admin/r2-video-upload ---
  {
    assert.equal((await fetch(`${base}/admin/r2-media-upload/prepare`, { method: 'POST' })).status, 401)
    assert.equal(
      (await fetch(`${base}/admin/r2-video-upload`, {
        method: 'POST',
        headers: { cookie: limitedCookie, origin: 'https://api.365d4u.test' },
      })).status,
      403,
    )

    const badMedia = await fetch(`${base}/admin/r2-media-upload/prepare`, {
      method: 'POST',
      headers: {
        cookie: superCookie,
        origin: 'https://api.365d4u.test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ filename: 'bad.exe', content_type: 'application/octet-stream', content_length: 10 }),
    })
    assert.equal(badMedia.status, 400)
    assert.equal((await badMedia.json() as any).code, 'INVALID_MEDIA_FILE')

    const badVideo = await fetch(`${base}/admin/r2-video-upload`, {
      method: 'POST',
      headers: {
        cookie: superCookie,
        origin: 'https://api.365d4u.test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ action: 'prepare', bytes: 999_999_999 }),
    })
    assert.equal(badVideo.status, 400)

    const bigMedia = await fetch(`${base}/admin/r2-media-upload/prepare`, {
      method: 'POST',
      headers: {
        cookie: superCookie,
        origin: 'https://api.365d4u.test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ pad: 'a'.repeat(5000) }),
    })
    assert.equal(bigMedia.status, 413)
  }

  // --- 11. Store: /store/track/resolve (migrated) & review uploads and Express passthrough for confirm ---
  {
    const noKey = await fetch(`${base}/store/track/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(noKey.status, 400)
    assert.equal((await noKey.json() as any).type, 'not_allowed')

    // Malformed JSON containing secret bearer token must be redacted to { code: 'INVALID_BODY' }
    const malformedTrack = await fetch(`${base}/store/track/resolve`, {
      method: 'POST',
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_2b1',
        'content-type': 'application/json',
      },
      body: '{"token":"pt_secret_must_never_leak"',
    })
    assert.equal(malformedTrack.status, 400)
    assert.equal(malformedTrack.headers.get('cache-control'), 'private, no-store')
    assert.equal(malformedTrack.headers.get('referrer-policy'), 'no-referrer')
    const malformedTrackBody = (await malformedTrack.json()) as any
    assert.deepEqual(malformedTrackBody, { code: 'INVALID_BODY' })

    // >2 KiB payload -> 413 { code: 'INVALID_BODY' }
    const bigTrack = await fetch(`${base}/store/track/resolve`, {
      method: 'POST',
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_2b1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ token: 'x'.repeat(2500) }),
    })
    assert.equal(bigTrack.status, 413)
    assert.deepEqual(await bigTrack.json(), { code: 'INVALID_BODY' })

    // Unknown valid-format token -> 404 { status: 'not_found' }
    const missingToken = 'pt_' + 'Z'.repeat(43)
    const resolveMissing = await fetch(`${base}/store/track/resolve`, {
      method: 'POST',
      headers: {
        [PUBLISHABLE_KEY_HEADER]: 'pk_live_2b1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ token: missingToken }),
    })
    assert.equal(resolveMissing.status, 404)
    assert.deepEqual(await resolveMissing.json(), { status: 'not_found' })

    // Only confirm is still handled by Express.
    for (const path of [
      '/store/track/confirm',
      '/store/review-media-upload/prepare',
      '/store/review-media-upload/complete',
      '/store/review-video-upload',
    ]) {
      const res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          [PUBLISHABLE_KEY_HEADER]: 'pk_live_2b1',
          'content-type': 'application/json',
        },
        body: '{}',
      })
      if (path === '/store/track/confirm') {
        assert.equal(res.status, 200)
        assert.equal((await res.json() as any).handled_by, 'express')
      } else {
        assert.equal(res.status, 401)
        assert.deepEqual(await res.json(), { message: 'Unauthorized' })
      }
    }
  }

  // --- 12. Protected payment & P0 Woo/CRM routes 100% raw passthrough ---
  {
    const ocean = await fetch(`${base}/webhooks/oceanpayment`, {
      method: 'POST',
      headers: { 'content-type': 'application/xml' },
      body: '<response><order_number>1001</order_number></response>',
    })
    assert.equal((await ocean.json() as any).handled_by, 'express')

    const wooCreate = await fetch(`${base}/wp-json/cus365d/v1/auto_create_order`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-forwarded-for': '203.0.113.99',
      },
      body: 'crm_id=12345&amount=299.00',
    })
    const wooCreateBody = (await wooCreate.json()) as any
    assert.equal(wooCreateBody.handled_by, 'express')
    assert.equal(wooCreateBody.xff, '203.0.113.99')
    assert.equal(wooCreateBody.raw_text, 'crm_id=12345&amount=299.00')

    const wooOrders = await fetch(`${base}/wp-json/wc/v3/orders/?source=mobile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.44' },
      body: JSON.stringify({ status: 'auto-draft' }),
    })
    const wooOrdersBody = (await wooOrders.json()) as any
    assert.equal(wooOrdersBody.handled_by, 'express')
    assert.equal(wooOrdersBody.xff, '198.51.100.44')
  }

  // --- 13. FASTIFY_COPROCESS_ENABLED=false instant rollback across all new namespaces ---
  {
    const handledBefore = fastifyHandled.length
    process.env.FASTIFY_COPROCESS_ENABLED = 'false'
    for (const [method, url] of [
      ['GET', '/auth/staff/iam/config'],
      ['POST', '/api/internal/iam/session-revoked'],
      ['GET', '/api/internal/storefront-preview/custom-orders'],
      ['POST', '/internal/croper/stage-media/sync'],
      ['POST', '/webhooks/comms/crm-status'],
      ['GET', '/admin/comms/overview'],
      ['GET', '/admin/staff-access/me'],
      ['GET', '/admin/customer-profiles'],
      ['GET', '/admin/order-progress-links'],
      ['POST', '/admin/r2-video-upload'],
      ['POST', '/store/track/resolve'],
    ] as const) {
      const res = await fetch(`${base}${url}`, { method })
      assert.equal(res.status, 200)
      assert.equal((await res.json() as any).handled_by, 'express', `Expected fallback for ${method} ${url}`)
    }
    assert.equal(fastifyHandled.length, handledBefore)
    process.env.FASTIFY_COPROCESS_ENABLED = 'true'
  }

  assert.ok(auditLogs.length >= 1, 'Expected staffAudit to capture audited admin/CLI requests')
})
