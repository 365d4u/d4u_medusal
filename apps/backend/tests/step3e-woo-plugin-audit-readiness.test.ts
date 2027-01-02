import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { Pool } from 'pg'

import { closeSharedPools } from '../src/db/pool'
import { hashScryptPassword } from '../src/lib/auth/scrypt-password'
import { resetGracefulShutdownForTests } from '../src/lib/graceful-shutdown'
import {
  createD4uInvoicePg,
  loadLegacyInvoiceOrderSnapshotPg,
  recordInvoiceAudit,
  recordInvoiceAuditBestEffort,
  recordD4uInvoiceManualRefundPg,
  updateD4uInvoiceContactPg,
  updateD4uInvoicePaymentPolicyPg,
  voidD4uInvoicePg,
} from '../src/lib/invoice-pg'
import { drainMailOutbox, SmtpUnknown } from '../src/lib/mail-outbox'
import { enqueueInvoiceEmail, drainInvoiceEmails } from '../src/lib/invoice-email'
import { invoiceHistory, invoiceStaffDetail } from '../src/lib/invoice-reporting'
import { enqueuePaidOrder } from '../src/lib/paid-notifications'
import { billAccess } from '../src/lib/payment-bills-query'
import { paymentBillDetail } from '../src/lib/payment-bills-detail'
import { invoiceAuditHealthy, legacyInvoiceTriggersRequired } from '../src/lib/runtime-preflight'
import {
  checkTriggerDropReadiness,
  CONTENT_RECORD_TRIGGER_TABLE,
  LEGACY_MEDUSA_TRIGGER_TABLES,
} from '../src/lib/trigger-drop-readiness'
import { invoiceSharePath } from '../src/lib/invoice-links'
import { wooMobileStats } from '../src/compat/woo-mobile/analytics'
import { fulfillD4uInvoicePg } from '../src/modules/unified-payment/adapters/invoice-pg-fulfill'
import { fundsSchema } from '../src/modules/payment-shared/schema'
import {
  getWooCompatStatus,
  isWooCompatCreateEnabled,
  isWooMobileEnabled,
  WOO_COMPAT_PLUGIN_MANIFEST,
} from '../src/plugins/woo-compat'
import runInstallmentRecovery, {
  legacyInvoiceInstallmentRecoveryEnabled,
} from '../src/jobs/invoice-installment-recovery'
import { createFastifyCoprocess } from '../src/server/core/coprocess'
import {
  createRouteMatcher,
  FASTIFY_COPROCESS_ROUTES,
  FASTIFY_ROUTES,
  SITE_PUBLISH_ROUTES,
  STEP3E_WOO_FASTIFY_ROUTES,
} from '../src/server/core/routes-manifest'
import { runMigrations } from '../src/shared/db-migrate'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { apiMethods } from './catalog-http-fixture'

const BACKEND_ROOT = resolve(__dirname, '..')
const REPO_ROOT = resolve(BACKEND_ROOT, '../..')
const SRC_ROOT = resolve(BACKEND_ROOT, 'src')
const MIGRATIONS_DIR = resolve(SRC_ROOT, 'db/migrations')
const TEST_ENV = 'test'
const TEST_ORIGIN = 'https://testmedusa.365d4u.com'
const TEST_SECRET = 'step3e-secret-key-0123456789abcdef0123456789abcdef'

function collectTsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectTsFiles(full))
    else if (entry.name.endsWith('.ts')) out.push(full)
  }
  return out
}

function extractImportSpecifiers(code: string): string[] {
  const specs: string[] = []
  for (const match of code.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)) {
    specs.push(match[1])
  }
  return specs
}

interface PgCluster {
  url: string
  stop: () => void
}

function startIsolatedPg17(): PgCluster {
  const dir = mkdtempSync(join(tmpdir(), 'step3e-pg17-'))
  const dataDir = join(dir, 'data')
  const sockDir = join(dir, 'sock')
  execFileSync('mkdir', ['-p', sockDir])
  const port = 28000 + Math.floor(Math.random() * 14000)
  execFileSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], {
    stdio: 'pipe',
  })
  execFileSync(
    'pg_ctl',
    ['-D', dataDir, '-l', join(dir, 'pg.log'), '-o', `-p ${port} -k ${sockDir} -h 127.0.0.1 -F`, 'start'],
    { stdio: 'pipe' },
  )
  execFileSync('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', 'step3e_main'], { stdio: 'pipe' })
  return {
    url: `postgres://postgres@127.0.0.1:${port}/step3e_main`,
    stop: () => {
      try {
        execFileSync('pg_ctl', ['-D', dataDir, '-m', 'immediate', 'stop'], { stdio: 'pipe' })
      } catch {
        // Ignore teardown error
      }
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

async function hashMedusaScrypt(password: string): Promise<string> {
  return hashScryptPassword(password)
}

async function seedFullPg17Schema(pool: Pool) {
  await pool.query(`
    CREATE SEQUENCE IF NOT EXISTS public.order_display_id_seq START WITH 250000 INCREMENT BY 1;

    CREATE TABLE public."user" (
      id text PRIMARY KEY,
      email text NOT NULL,
      first_name text,
      last_name text,
      metadata jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.auth_identity (
      id text PRIMARY KEY,
      app_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.provider_identity (
      id text PRIMARY KEY,
      entity_id text NOT NULL,
      provider text NOT NULL,
      auth_identity_id text NOT NULL,
      user_metadata jsonb DEFAULT '{}'::jsonb,
      provider_metadata jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.auth_mfa_factor (
      id text PRIMARY KEY,
      auth_identity_id text NOT NULL,
      type text NOT NULL DEFAULT 'totp',
      status text NOT NULL DEFAULT 'active',
      created_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.d4u_content_record (
      id text PRIMARY KEY,
      key text NOT NULL,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE UNIQUE INDEX uq_d4u_content_record_key ON public.d4u_content_record (key) WHERE deleted_at IS NULL;

    CREATE TABLE public.d4u_staff_iam_binding (
      id text PRIMARY KEY,
      user_id text NOT NULL,
      status text NOT NULL DEFAULT 'active',
      deleted_at timestamptz
    );

    CREATE TABLE public.d4u_custom_order (
      id text PRIMARY KEY,
      order_no text,
      title text,
      customer_email text,
      medusa_order_id text,
      customer_id text,
      status text DEFAULT 'active',
      currency_code text DEFAULT 'usd',
      product_total_cents bigint DEFAULT 0,
      shipping_fee_cents bigint DEFAULT 0,
      paid_total_cents bigint DEFAULT 0,
      refunded_total_cents bigint DEFAULT 0,
      source text,
      spec_json jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.d4u_custom_payment_card (
      id text PRIMARY KEY, card_no text, customer_id text, customer_email text, status text, access_token text,
      currency_code text DEFAULT 'usd', total_amount_cents bigint DEFAULT 0, items_json jsonb DEFAULT '[]'::jsonb,
      provider text, provider_payment_id text, paid_at timestamptz, expires_at timestamptz,
      receipt_json jsonb, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_custom_payment_tranche (
      id text PRIMARY KEY, custom_order_id text, payment_card_id text, provider_payment_id text, provider text,
      amount_cents bigint, currency_code text DEFAULT 'usd', status text,
      metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb, paid_at timestamptz,
      created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_custom_refund (
      id text PRIMARY KEY, custom_order_id text, payment_intent_id text, tranche_id text, provider_refund_id text, provider_family text,
      amount_cents bigint, currency_code text DEFAULT 'usd', status text, completed_at timestamptz, failure_reason text,
      metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_order_source (
      id text PRIMARY KEY, source_system text NOT NULL, source_key text NOT NULL,
      order_id text NOT NULL, legacy_id text, legacy_order_no text
    );
    CREATE TABLE public.d4u_order (
      id text PRIMARY KEY,
      order_no text NOT NULL UNIQUE,
      legacy_order_no text,
      origin text NOT NULL DEFAULT 'custom_native',
      fulfillment_mode text NOT NULL DEFAULT 'bespoke',
      title text NOT NULL DEFAULT 'Custom Piece',
      status text NOT NULL DEFAULT 'active',
      customer_no text,
      medusa_order_id text,
      currency_code text NOT NULL DEFAULT 'usd',
      minor_digits integer NOT NULL DEFAULT 2,
      product_total_cents bigint NOT NULL DEFAULT 0,
      shipping_fee_cents bigint NOT NULL DEFAULT 0,
      adjustment_cents bigint NOT NULL DEFAULT 0,
      grand_total_cents bigint NOT NULL DEFAULT 0,
      total_paid_cents bigint NOT NULL DEFAULT 0,
      paid_ratio_bps integer NOT NULL DEFAULT 0,
      payment_state text NOT NULL DEFAULT 'unpaid',
      is_test boolean NOT NULL DEFAULT false,
      detail_json jsonb NOT NULL DEFAULT '{"payment_basis":"links"}'::jsonb,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.d4u_shipping_fee_bill (
      id text PRIMARY KEY, bill_no text, amount_cents bigint, paid_payment_card_id text,
      provider_payment_id text, provider text, customer_id text, paid_total_cents bigint,
      currency_code text DEFAULT 'usd', status text, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_order_payment_link (
      id text PRIMARY KEY,
      business_env text NOT NULL,
      gateway_family text NOT NULL,
      external_tx_id text NOT NULL,
      source_kind text NOT NULL,
      source_ref text NOT NULL,
      fact_key text NOT NULL,
      entry_kind text NOT NULL,
      target_kind text NOT NULL,
      order_id text,
      shipping_fee_bill_id text,
      target_key text GENERATED ALWAYS AS (
        CASE WHEN target_kind = 'order' THEN 'order:' || order_id
             WHEN target_kind = 'shipping_fee_bill' THEN 'shipping_fee_bill:' || shipping_fee_bill_id
             ELSE 'unallocated' END
      ) STORED,
      delta_cents bigint NOT NULL,
      currency_code text NOT NULL DEFAULT 'usd',
      occurred_at timestamptz NOT NULL DEFAULT now(),
      actor_id text,
      proof_ref text,
      manual_refund jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.d4u_woo_payment_link (
      order_number bigint PRIMARY KEY,
      key_hash text NOT NULL,
      alias_hash text,
      token text NOT NULL,
      amount numeric NOT NULL,
      paypal_order text,
      deferred_ref text,
      deferred_id text,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.d4u_woo_receipt (
      order_number bigint NOT NULL,
      method text NOT NULL,
      transaction_id text NOT NULL,
      state text NOT NULL,
      amount numeric NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      seen_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (method, transaction_id, state)
    );

    CREATE TABLE public.order_address (
      id text PRIMARY KEY,
      company text,
      first_name text,
      last_name text,
      address_1 text,
      address_2 text,
      city text,
      country_code text,
      province text,
      postal_code text,
      phone text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public."order" (
      id text PRIMARY KEY,
      display_id integer NOT NULL DEFAULT nextval('public.order_display_id_seq'),
      version integer NOT NULL DEFAULT 1,
      status text NOT NULL DEFAULT 'pending',
      email text,
      customer_id text,
      currency_code text NOT NULL DEFAULT 'usd',
      shipping_address_id text,
      billing_address_id text,
      is_draft_order boolean NOT NULL DEFAULT false,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      canceled_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.order_cart (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      cart_id text NOT NULL,
      deleted_at timestamptz
    );

    CREATE TABLE public.order_summary (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      totals jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.order_line_item (
      id text PRIMARY KEY,
      title text NOT NULL,
      subtitle text,
      product_id text,
      product_title text,
      variant_id text,
      variant_title text,
      variant_sku text,
      unit_price numeric NOT NULL DEFAULT 0,
      is_tax_inclusive boolean NOT NULL DEFAULT false,
      thumbnail text,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.order_item (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      item_id text NOT NULL,
      quantity numeric NOT NULL DEFAULT 1,
      return_received_quantity numeric NOT NULL DEFAULT 0,
      return_dismissed_quantity numeric NOT NULL DEFAULT 0,
      unit_price numeric,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.order_line_item_tax_line (
      id text PRIMARY KEY,
      item_id text NOT NULL,
      rate numeric NOT NULL DEFAULT 0,
      code text,
      deleted_at timestamptz
    );

    CREATE TABLE public.order_line_item_adjustment (
      id text PRIMARY KEY,
      item_id text NOT NULL,
      amount numeric NOT NULL DEFAULT 0,
      is_tax_inclusive boolean NOT NULL DEFAULT false,
      version integer NOT NULL DEFAULT 1,
      code text,
      deleted_at timestamptz
    );

    CREATE TABLE public.order_shipping_method (
      id text PRIMARY KEY,
      name text,
      amount numeric NOT NULL DEFAULT 0,
      is_tax_inclusive boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.order_shipping_method_tax_line (
      id text PRIMARY KEY,
      shipping_method_id text NOT NULL,
      rate numeric NOT NULL DEFAULT 0,
      code text,
      deleted_at timestamptz
    );

    CREATE TABLE public.order_shipping_method_adjustment (
      id text PRIMARY KEY,
      shipping_method_id text NOT NULL,
      amount numeric NOT NULL DEFAULT 0,
      is_tax_inclusive boolean NOT NULL DEFAULT false,
      version integer NOT NULL DEFAULT 1,
      code text,
      deleted_at timestamptz
    );

    CREATE TABLE public.order_shipping (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      shipping_method_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      return_id text,
      deleted_at timestamptz
    );

    CREATE TABLE public.order_credit_line (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      amount numeric NOT NULL DEFAULT 0,
      deleted_at timestamptz
    );

    CREATE TABLE public.order_transaction (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      amount numeric NOT NULL DEFAULT 0,
      deleted_at timestamptz
    );

    CREATE TABLE public.order_change (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      change_type text,
      status text,
      description text,
      internal_note text,
      created_by text,
      requested_by text,
      confirmed_by text,
      declined_by text,
      canceled_by text,
      requested_at timestamptz,
      confirmed_at timestamptz,
      declined_at timestamptz,
      canceled_at timestamptz,
      declined_reason text,
      deleted_at timestamptz
    );

    CREATE TABLE public."return" (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      received_at timestamptz,
      canceled_at timestamptz,
      deleted_at timestamptz
    );

    CREATE TABLE public.return_item (
      id text PRIMARY KEY,
      return_id text NOT NULL,
      item_id text NOT NULL,
      received_quantity numeric NOT NULL DEFAULT 0,
      deleted_at timestamptz
    );

    CREATE TABLE public.payment_collection (
      id text PRIMARY KEY,
      amount numeric NOT NULL DEFAULT 0,
      currency_code text NOT NULL DEFAULT 'usd',
      authorized_amount numeric NOT NULL DEFAULT 0,
      captured_amount numeric NOT NULL DEFAULT 0,
      refunded_amount numeric NOT NULL DEFAULT 0,
      completed_at timestamptz,
      status text NOT NULL DEFAULT 'not_paid',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.order_payment_collection (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      payment_collection_id text NOT NULL,
      deleted_at timestamptz
    );

    CREATE TABLE public.payment_session (
      id text PRIMARY KEY,
      payment_collection_id text NOT NULL,
      provider_id text NOT NULL,
      amount numeric NOT NULL DEFAULT 0,
      currency_code text NOT NULL DEFAULT 'usd',
      status text NOT NULL DEFAULT 'pending',
      data jsonb NOT NULL DEFAULT '{}'::jsonb,
      authorized_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.payment (
      id text PRIMARY KEY,
      payment_collection_id text NOT NULL,
      payment_session_id text,
      provider_id text NOT NULL,
      amount numeric NOT NULL DEFAULT 0,
      currency_code text NOT NULL DEFAULT 'usd',
      data jsonb NOT NULL DEFAULT '{}'::jsonb,
      captured_at timestamptz,
      canceled_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.capture (
      id text PRIMARY KEY,
      payment_id text NOT NULL,
      amount numeric NOT NULL DEFAULT 0,
      created_by text,
      created_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.refund (
      id text PRIMARY KEY,
      payment_id text NOT NULL,
      amount numeric NOT NULL DEFAULT 0,
      status text DEFAULT 'succeeded',
      note text,
      refund_reason_id text,
      idempotency_key text,
      created_by text,
      created_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    -- Catalog & Inventory tables for pure-PG GET /wp-json/wc/v3/products
    CREATE TABLE public.product (
      id text PRIMARY KEY,
      title text NOT NULL,
      handle text NOT NULL,
      subtitle text,
      description text,
      status text NOT NULL DEFAULT 'published',
      thumbnail text,
      weight numeric,
      height numeric,
      width numeric,
      length numeric,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE public.image (
      id text PRIMARY KEY,
      product_id text NOT NULL,
      url text NOT NULL,
      rank integer NOT NULL DEFAULT 0,
      deleted_at timestamptz
    );

    CREATE TABLE public.product_variant (
      id text PRIMARY KEY,
      product_id text NOT NULL,
      title text NOT NULL DEFAULT 'Default',
      sku text,
      manage_inventory boolean NOT NULL DEFAULT false,
      allow_backorder boolean NOT NULL DEFAULT false,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      deleted_at timestamptz
    );

    CREATE TABLE public.price_set (
      id text PRIMARY KEY,
      deleted_at timestamptz
    );

    CREATE TABLE public.product_variant_price_set (
      id text PRIMARY KEY,
      variant_id text NOT NULL,
      price_set_id text NOT NULL,
      deleted_at timestamptz
    );

    CREATE TABLE public.price_list (
      id text PRIMARY KEY,
      type text NOT NULL DEFAULT 'sale',
      status text NOT NULL DEFAULT 'active',
      starts_at timestamptz,
      ends_at timestamptz,
      rules_count integer NOT NULL DEFAULT 0,
      deleted_at timestamptz
    );

    CREATE TABLE public.price_list_rule (
      id text PRIMARY KEY,
      price_list_id text NOT NULL,
      attribute text NOT NULL,
      value jsonb NOT NULL,
      deleted_at timestamptz
    );

    CREATE TABLE public.price_preference (
      id text PRIMARY KEY,
      attribute text NOT NULL,
      value text NOT NULL,
      is_tax_inclusive boolean NOT NULL DEFAULT false,
      deleted_at timestamptz
    );

    CREATE TABLE public.price (
      id text PRIMARY KEY,
      price_set_id text NOT NULL,
      amount numeric NOT NULL,
      raw_amount jsonb,
      currency_code text NOT NULL DEFAULT 'usd',
      min_quantity numeric,
      max_quantity numeric,
      price_list_id text,
      rules_count integer NOT NULL DEFAULT 0,
      deleted_at timestamptz
    );

    CREATE TABLE public.price_rule (
      id text PRIMARY KEY,
      price_id text NOT NULL,
      attribute text NOT NULL,
      operator text NOT NULL DEFAULT 'eq',
      value text NOT NULL,
      deleted_at timestamptz
    );

    CREATE TABLE public.product_variant_inventory_item (
      id text PRIMARY KEY,
      variant_id text NOT NULL,
      inventory_item_id text NOT NULL,
      required_quantity integer NOT NULL DEFAULT 1,
      deleted_at timestamptz
    );

    CREATE TABLE public.inventory_item (
      id text PRIMARY KEY,
      deleted_at timestamptz
    );

    CREATE TABLE public.inventory_level (
      id text PRIMARY KEY,
      inventory_item_id text NOT NULL,
      location_id text NOT NULL,
      stocked_quantity integer NOT NULL DEFAULT 0,
      reserved_quantity integer NOT NULL DEFAULT 0,
      deleted_at timestamptz
    );

    CREATE TABLE public.sales_channel_stock_location (
      id text PRIMARY KEY,
      sales_channel_id text NOT NULL,
      stock_location_id text NOT NULL,
      deleted_at timestamptz
    );
  `)

  // Install legacy invoice audit schema + 11 triggers via canonical scripts/sql/invoice-audit.sql
  const invoiceAuditSql = readFileSync(join(REPO_ROOT, 'scripts/sql/invoice-audit.sql'), 'utf8')
  await pool.query(invoiceAuditSql)

  // Install unified payment + funds schema
  for (const stmt of fundsSchema) {
    await pool.query(stmt)
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.d4u_payment_contact (
      id text PRIMARY KEY,
      business_env text NOT NULL,
      target_type text NOT NULL,
      target_id text NOT NULL,
      provider_id text NOT NULL,
      session_id text NOT NULL,
      collection_id text,
      payment_version text NOT NULL DEFAULT '0',
      contact_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.d4u_notification_review (
      business_env text NOT NULL,
      job text NOT NULL,
      source_id text NOT NULL,
      revision text NOT NULL,
      reason text,
      state text,
      attempts integer DEFAULT 1,
      next_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (business_env, job, source_id, revision)
    );
    CREATE TABLE IF NOT EXISTS public.d4u_payment_refund_guard (
      id text PRIMARY KEY,
      business_env text NOT NULL,
      session_id text,
      request_key text,
      psp_refund_id text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.d4u_payment_intent (
      id text PRIMARY KEY,
      business_env text NOT NULL,
      intent_no text NOT NULL,
      gateway_order_no text,
      target_type text NOT NULL,
      target_id text NOT NULL,
      target_display_ref text NOT NULL,
      resource_keys text[] NOT NULL DEFAULT '{}'::text[],
      plan_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      payer_email text NOT NULL DEFAULT '',
      channel text NOT NULL,
      provider_id text NOT NULL,
      amount_cents bigint NOT NULL,
      currency_code text NOT NULL DEFAULT 'usd',
      status text NOT NULL,
      clearing_kind text,
      provider_session_id text,
      provider_payment_id text,
      posting_collection_id text,
      posting_session_id text,
      fulfilled_order_id text,
      capture_lease_until timestamptz,
      clearing_until timestamptz,
      recovery_lease_token text,
      authorized_at timestamptz,
      captured_at timestamptz,
      settled_at timestamptz,
      expires_at timestamptz,
      failed_at timestamptz,
      canceled_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `)

  // Apply all d4u_* SQL migrations (includes d4u_invoice, d4u_invoice_item, d4u_invoice_refund, etc.)
  await runMigrations(pool, { dir: MIGRATIONS_DIR })
}

test('Step 3E static boundaries, one-way Woo plugin isolation, route manifest counts (426 Fastify + 79 Express = 505; +10 native = 515), and SQL template safety', () => {
  // 1. Default switches remain strictly safe
  assert.equal(legacyInvoiceInstallmentRecoveryEnabled({}), true)
  assert.equal(legacyInvoiceInstallmentRecoveryEnabled({ LEGACY_INVOICE_INSTALLMENT_RECOVERY_ENABLED: 'true' }), true)
  assert.equal(legacyInvoiceInstallmentRecoveryEnabled({ LEGACY_INVOICE_INSTALLMENT_RECOVERY_ENABLED: 'false' }), false)
  assert.equal(legacyInvoiceInstallmentRecoveryEnabled({ LEGACY_INVOICE_INSTALLMENT_RECOVERY_ENABLED: '0' }), false)
  assert.equal(legacyInvoiceTriggersRequired({}), false)
  assert.equal(isWooMobileEnabled({}), false)
  assert.equal(isWooCompatCreateEnabled({}), false)
  assert.deepEqual(getWooCompatStatus({ WOO_MOBILE_ENABLED: 'true', WOO_COMPAT_CREATE_ENABLED: 'false' }), {
    wooMobileEnabled: true,
    crmCreateEnabled: false,
  })

  // 2. Zero @medusajs/*, zero new Pool(), zero req.scope=, zero .listen() across src/server/** & src/plugins/woo-compat/**
  for (const dir of [join(SRC_ROOT, 'server'), join(SRC_ROOT, 'plugins', 'woo-compat')]) {
    for (const file of collectTsFiles(dir)) {
      const rel = relative(SRC_ROOT, file)
      const code = readFileSync(file, 'utf8')
      const specs = extractImportSpecifiers(code)
      for (const spec of specs) {
        assert.equal(spec.startsWith('@medusajs/'), false, `Forbidden @medusajs/* import "${spec}" in ${rel}`)
      }
      assert.doesNotMatch(code, /\bnew\s+(?:pg\.)?Pool\s*\(/, `${rel} must not construct new Pool()`)
      assert.doesNotMatch(code, /req\.scope\s*=/, `${rel} must not fabricate req.scope`)
      const stripped = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
      assert.doesNotMatch(stripped, /\.listen\s*\(/, `${rel} must never call .listen()`)
    }
  }

  // 3. One-way P0 Woo plugin boundary across core business layers:
  //    modules/**, workflows/**, server/{admin,store,auth,internal,webhooks,core}/**
  //    ONLY server/core/app.ts may import ../woo-compat (and never compat/woo-mobile or plugins/woo-compat directly).
  for (const dir of ['modules', 'workflows', 'server']) {
    for (const file of collectTsFiles(join(SRC_ROOT, dir))) {
      const rel = relative(SRC_ROOT, file)
      if (rel.startsWith('server/woo-compat/')) {
        for (const spec of extractImportSpecifiers(readFileSync(file, 'utf8'))) {
          assert.doesNotMatch(spec, /(?:^|\/)(?:admin|store)(?:\/|$)/, `${rel} must not import admin/store`)
        }
        continue
      }
      const specs = extractImportSpecifiers(readFileSync(file, 'utf8'))
      for (const spec of specs) {
        assert.equal(
          spec.includes('compat/woo-mobile') || spec.includes('plugins/woo-compat'),
          false,
          `Core module ${rel} must not import Woo compat layer ("${spec}")`,
        )
        if (rel === 'server/core/app.ts') {
          if (spec.includes('woo-compat')) {
            assert.equal(spec, '../woo-compat', `app.ts may only mount '../woo-compat', got "${spec}"`)
          }
        } else {
          assert.equal(
            spec.includes('server/woo-compat') || spec === '../woo-compat' || spec.startsWith('../woo-compat/'),
            false,
            `Core module ${rel} must not import server/woo-compat ("${spec}")`,
          )
        }
      }
    }
  }

  // 4. Pure-PG Woo compat modules must have zero @medusajs/* imports
  for (const rel of ['compat/woo-mobile/products.ts', 'compat/woo-mobile/order-draft-reads.ts', 'compat/woo-mobile/order-read-routes.ts']) {
    const code = readFileSync(join(SRC_ROOT, rel), 'utf8')
    assert.doesNotMatch(code, /['"]@medusajs\//, `${rel} must have zero @medusajs/* imports`)
  }

  // 5. Exact Step 3E route manifest counts, zero conflicts, and 505 / 515 total accounting
  assert.equal(STEP3E_WOO_FASTIFY_ROUTES.length, 25)
  const step3eEndpoints = STEP3E_WOO_FASTIFY_ROUTES.flatMap(r => r.methods.map(m => `${m} ${r.pattern}`))
  assert.equal(step3eEndpoints.length, 31)
  assert.equal(new Set(step3eEndpoints).size, 31)

  const api = apiMethods()
  assert.equal(api.size, 505)
  const migrated = FASTIFY_COPROCESS_ROUTES.flatMap(r => r.methods.map(m => `${m} ${r.pattern}`))
  assert.equal(FASTIFY_COPROCESS_ROUTES.length, 389)
  assert.equal(migrated.length, 426)
  assert.equal(new Set(migrated).size, 426)
  assert.equal(SITE_PUBLISH_ROUTES.length, 10)
  const allFastifyEndpoints = FASTIFY_ROUTES.flatMap(r => r.methods.map(m => `${m} ${r.pattern}`))
  assert.equal(allFastifyEndpoints.length, 436)
  assert.equal(new Set(allFastifyEndpoints).size, 436)

  for (const route of migrated) {
    assert.ok(api.delete(route), `Migrated route missing from src/api/**: ${route}`)
  }
  assert.equal(api.size, 79)
  assert.equal(migrated.length + api.size, 505)
  assert.equal(allFastifyEndpoints.length + api.size, 515)

  // Every Step 3E route has an intact Express fallback file
  for (const entry of STEP3E_WOO_FASTIFY_ROUTES) {
    const fallback = join(
      SRC_ROOT,
      'api',
      ...entry.pattern.replace(/^\/+/, '').split('/').map(s => (s.startsWith(':') ? `[${s.slice(1)}]` : s)),
      'route.ts',
    )
    assert.equal(existsSync(fallback), true, `Express fallback missing for ${entry.pattern}: ${fallback}`)
  }

  // The 5 Medusa-coupled Woo write endpoints stay strictly on Express
  const matcher = createRouteMatcher(FASTIFY_ROUTES)
  for (const [method, path] of [
    ['POST', '/wp-json/cus365d/v1/auto_create_order'],
    ['POST', '/wp-json/wc/v3/orders'],
    ['POST', '/wp-json/wc/v3/orders/250001'],
    ['PUT', '/wp-json/wc/v3/orders/250001'],
    ['DELETE', '/wp-json/wc/v3/orders/250001'],
  ] as const) {
    assert.equal(matcher.match(method, path), undefined, `Write route must stay on Express: ${method} ${path}`)
  }

  // 6. Trigger drop SQL template is outside src/db/migrations/ and safe
  const sqlPath = join(BACKEND_ROOT, 'scripts/sql/drop-legacy-invoice-triggers.sql')
  assert.equal(existsSync(sqlPath), true)
  const sql = readFileSync(sqlPath, 'utf8')
  assert.match(sql, /SET LOCAL lock_timeout\s*=\s*'5s'/i)
  assert.match(sql, /DROP TRIGGER IF EXISTS d4u_invoice_change/i)
  assert.doesNotMatch(sql, /DROP TABLE/i)
  assert.doesNotMatch(sql, /DROP FUNCTION/i)
  for (const tbl of LEGACY_MEDUSA_TRIGGER_TABLES) {
    assert.ok(sql.includes(`'${tbl}'`), `SQL template must cover legacy table ${tbl}`)
  }
  assert.doesNotMatch(sql, /'d4u_content_record'/, 'SQL template must NOT drop d4u_content_record trigger')
  assert.ok(WOO_COMPAT_PLUGIN_MANIFEST.directories.includes('apps/backend/src/server/woo-compat'))
})

test('Step 3E isolated PG 17 + real Fastify 5 HTTP: all 31 Woo/CRM endpoints, form-urlencoded, 415 gzip, MFA, switches, and FASTIFY_COPROCESS_ENABLED=false fallback', async t => {
  resetGracefulShutdownForTests()
  await closeSharedPools()
  t.mock.method(auditQueue, 'add', () => {})

  const cluster = startIsolatedPg17()
  const pool = new Pool({ connectionString: cluster.url })
  const prevEnv = { ...process.env }

  const coprocess = createFastifyCoprocess({ registerShutdown: false })
  await coprocess.prepare()

  const fallbackHits: string[] = []
  const server = http.createServer((req, res) => {
    coprocess.dispatch(req, res, (fallbackReq, fallbackRes) => {
      fallbackHits.push(`${fallbackReq.method} ${fallbackReq.url}`)
      fallbackRes.statusCode = 299
      fallbackRes.setHeader('x-express-fallback', 'true')
      fallbackRes.setHeader('content-type', 'application/json')
      fallbackRes.end(JSON.stringify({ fallback: true, method: fallbackReq.method, url: fallbackReq.url }))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`

  t.after(async () => {
    server.close()
    await coprocess.close()
    process.env = prevEnv
    await closeSharedPools()
    await pool.end()
    resetGracefulShutdownForTests()
    cluster.stop()
  })

  await seedFullPg17Schema(pool)

  const consumerKey = 'ck_step3e_test_key'
  const consumerSecret = 'cs_step3e_test_secret'
  process.env.DATABASE_URL = cluster.url
  process.env.BUSINESS_ENVIRONMENT = TEST_ENV
  process.env.NODE_ENV = 'test'
  process.env.STOREFRONT_URL = TEST_ORIGIN
  process.env.COOKIE_SECRET = TEST_SECRET
  process.env.JWT_SECRET = TEST_SECRET
  process.env.STAFF_ACCESS_ENABLED = 'false'
  process.env.STAFF_IAM_ENABLED = 'false'
  process.env.WOO_MOBILE_ENABLED = 'true'
  process.env.WOO_COMPAT_CREATE_ENABLED = 'false'
  process.env.WOO_COMPAT_CONSUMER_KEY = consumerKey
  process.env.WOO_COMPAT_CONSUMER_SECRET = consumerSecret
  process.env.WOO_COMPAT_TIMEZONE = 'UTC'
  process.env.FASTIFY_COPROCESS_ENABLED = 'true'

  // Seed staff users (one normal, one with MFA enabled)
  const staffId = 'user_step3e_staff'
  const staffEmail = 'staff-step3e@365d4u.com'
  const staffPass = 'Step3eStaffPass!2027'
  const mfaStaffId = 'user_step3e_mfa'
  const mfaStaffEmail = 'mfa-step3e@365d4u.com'
  const mfaStaffPass = 'Step3eMfaPass!2027'
  await pool.query(
    `INSERT INTO public."user"(id, email, first_name, last_name) VALUES
      ($1, $2, 'Alice', 'Ops'),
      ($3, $4, 'Bob', 'Mfa')`,
    [staffId, staffEmail, mfaStaffId, mfaStaffEmail],
  )
  await pool.query(
    `INSERT INTO public.auth_identity(id, app_metadata) VALUES
      ('ai_staff_1', jsonb_build_object('user_id', $1::text)),
      ('ai_staff_mfa', jsonb_build_object('user_id', $2::text))`,
    [staffId, mfaStaffId],
  )
  await pool.query(
    `INSERT INTO public.provider_identity(id, entity_id, provider, auth_identity_id, provider_metadata) VALUES
      ('pi_staff_1', $1, 'emailpass', 'ai_staff_1', jsonb_build_object('password', $2::text)),
      ('pi_staff_mfa', $3, 'emailpass', 'ai_staff_mfa', jsonb_build_object('password', $4::text))`,
    [staffEmail, await hashMedusaScrypt(staffPass), mfaStaffEmail, await hashMedusaScrypt(mfaStaffPass)],
  )
  await pool.query(
    `INSERT INTO public.auth_mfa_factor(id, auth_identity_id, type, status) VALUES ('mfa_1', 'ai_staff_mfa', 'totp', 'enabled')`,
  )

  // Seed store catalog config + published products + prices + inventory (pure PG!)
  await pool.query(
    `INSERT INTO public.d4u_content_record(id, key, payload) VALUES
      ('store_cfg', 'store', '{"region_id":"reg_usd","sales_channel_id":"sc_web"}'::jsonb)`,
  )
  await pool.query(`
    INSERT INTO public.product(id, title, handle, subtitle, description, status, thumbnail, weight, length, width, height, metadata)
    VALUES
      ('prod_ring_1', 'Diamond Halo Ring', 'diamond-halo-ring', '14K Gold', 'Handcrafted ring', 'published',
       'https://cdn.365d4u.com/ring-thumb.jpg', 12, 10, 8, 5, '{"legacy_id":"7701"}'::jsonb),
      ('prod_chain_2', 'Cuban Link Chain', 'cuban-link-chain', 'Solid Gold', 'Heavy link', 'published',
       'https://cdn.365d4u.com/chain-thumb.jpg', 25, 20, 2, 1, '{"legacy_id":"7702","legacy":{"type":"variable"}}'::jsonb);
    INSERT INTO public.image(id, product_id, url, rank) VALUES
      ('img_1', 'prod_ring_1', 'https://cdn.365d4u.com/ring-side.jpg', 1);
    INSERT INTO public.product_variant(id, product_id, title, sku, manage_inventory, allow_backorder, metadata) VALUES
      ('var_ring_1', 'prod_ring_1', 'Size 7', 'SKU-RING-7', true, false, '{"legacy_id":"8801"}'::jsonb),
      ('var_chain_1', 'prod_chain_2', '18 inch', 'SKU-CH-18', false, false, '{"legacy_id":"8802"}'::jsonb),
      ('var_chain_2', 'prod_chain_2', '20 inch', 'SKU-CH-20', false, true, '{"legacy_id":"8803"}'::jsonb);
    INSERT INTO public.price_set(id) VALUES ('ps_ring_1'), ('ps_chain_1'), ('ps_chain_2');
    INSERT INTO public.product_variant_price_set(id, variant_id, price_set_id) VALUES
      ('pvps_1', 'var_ring_1', 'ps_ring_1'),
      ('pvps_2', 'var_chain_1', 'ps_chain_1'),
      ('pvps_3', 'var_chain_2', 'ps_chain_2');
    INSERT INTO public.price_list(id, type, status, rules_count) VALUES ('pl_sale', 'sale', 'active', 0);
    INSERT INTO public.price(id, price_set_id, amount, currency_code, price_list_id, rules_count) VALUES
      ('pr_ring_base', 'ps_ring_1', 299.00, 'usd', NULL, 0),
      ('pr_ring_sale', 'ps_ring_1', 249.00, 'usd', 'pl_sale', 0),
      ('pr_chain_1', 'ps_chain_1', 120.00, 'usd', NULL, 0),
      ('pr_chain_2', 'ps_chain_2', 150.00, 'usd', NULL, 0);
    INSERT INTO public.inventory_item(id) VALUES ('inv_item_ring');
    INSERT INTO public.product_variant_inventory_item(id, variant_id, inventory_item_id, required_quantity)
      VALUES ('pv_inv_1', 'var_ring_1', 'inv_item_ring', 1);
    INSERT INTO public.sales_channel_stock_location(id, sales_channel_id, stock_location_id)
      VALUES ('scsl_1', 'sc_web', 'loc_main');
    INSERT INTO public.inventory_level(id, inventory_item_id, location_id, stocked_quantity, reserved_quantity)
      VALUES ('il_1', 'inv_item_ring', 'loc_main', 7, 2);
  `)

  // Seed legacy Medusa "order" invoice (#250010) + standard checkout order (#250011) + new d4u_invoice (#250020)
  await pool.query(`
    INSERT INTO public.order_address(id, first_name, last_name, address_1, city, province, postal_code, country_code, phone)
    VALUES ('addr_legacy_1', 'Legacy', 'Buyer', '100 Main St', 'Austin', 'TX', '78701', 'us', '+15125550101');
    INSERT INTO public."order"(id, display_id, status, email, currency_code, shipping_address_id, billing_address_id, metadata, created_at, updated_at)
    VALUES
      ('ord_legacy_inv', 250010, 'pending', 'legacy@example.com', 'usd', 'addr_legacy_1', 'addr_legacy_1',
       '{"is_invoice":true,"woo_compat":true,"is_crm_order":1,"_crm":"991001","_wc_order_attribution_source_type":"admin"}'::jsonb,
       '2027-01-01T10:00:00Z', '2027-01-01T10:00:00Z'),
      ('ord_legacy_shop', 250011, 'pending', 'shop@example.com', 'usd', 'addr_legacy_1', 'addr_legacy_1',
       '{"_wc_order_attribution_source_type":"utm"}'::jsonb,
       '2027-01-02T08:00:00Z', '2027-01-02T08:00:00Z');
    INSERT INTO public.order_summary(id, order_id, version, totals) VALUES
      ('sum_1', 'ord_legacy_inv', 1, '{"current_order_total":85}'::jsonb),
      ('sum_2', 'ord_legacy_shop', 1, '{"current_order_total":249,"tax_total":12,"discount_total":5,"shipping_total":15}'::jsonb);
    INSERT INTO public.order_line_item(id, title, product_id, variant_sku, unit_price) VALUES
      ('li_inv_1', 'Legacy CRM Bill', NULL, NULL, 85),
      ('li_shop_1', 'Diamond Halo Ring', 'prod_ring_1', 'SKU-RING-7', 249);
    INSERT INTO public.order_item(id, order_id, item_id, quantity, unit_price, version) VALUES
      ('oi_inv_1', 'ord_legacy_inv', 'li_inv_1', 1, 85, 1),
      ('oi_shop_1', 'ord_legacy_shop', 'li_shop_1', 1, 249, 1);
    INSERT INTO public.payment_collection(id, amount, currency_code, captured_amount, status) VALUES
      ('pc_legacy_inv', 85, 'usd', 0, 'not_paid'),
      ('pc_legacy_shop', 249, 'usd', 249, 'completed');
    INSERT INTO public.order_payment_collection(id, order_id, payment_collection_id) VALUES
      ('opc_1', 'ord_legacy_inv', 'pc_legacy_inv'),
      ('opc_2', 'ord_legacy_shop', 'pc_legacy_shop');
    INSERT INTO public.payment(id, payment_collection_id, provider_id, amount, currency_code, captured_at, data) VALUES
      ('pay_shop_1', 'pc_legacy_shop', 'pp_paypal_paypal', 249, 'usd', '2027-01-02T08:05:00Z', '{"capture_id":"CAP_SHOP_1"}'::jsonb);
    INSERT INTO public.capture(id, payment_id, amount, created_at) VALUES
      ('cap_shop_1', 'pay_shop_1', 249, '2027-01-02T08:05:00Z');
    INSERT INTO public.d4u_content_record(id, key, payload) VALUES
      ('inv_doc_legacy', 'invoice:250010', jsonb_build_object(
        'order_id','ord_legacy_inv','display_id','250010','token','${'a'.repeat(64)}',
        'payment_collection_id','pc_legacy_inv','amount',85,'currency_code','usd','customer_note','Legacy note'
      ));
  `)

  const hexHash = (s: string) => createHash('sha256').update(s).digest('hex')
  const createdPgInv = await createD4uInvoicePg(pool, {
    items: [{ title: 'PG Native Custom Ring', quantity: 1, unit_price: 199 }],
    note: 'PG invoice note',
    actor: staffId,
    requestKey: hexHash('req-pg-inv-1'),
    requestFingerprint: hexHash('fp-pg-inv-1'),
    writeChannel: 'crm',
    metadata: { woo_compat: true, is_crm_order: 1, _crm: '992002', _wc_order_attribution_source_type: 'admin' },
  })
  const pgInvRecord = createdPgInv.record!
  const pgInvNo = String(pgInvRecord.display_id)
  await pool.query(
    `INSERT INTO public.d4u_payment_intent (
       id, business_env, intent_no, target_type, target_id, target_display_ref,
       payer_email, channel, provider_id, amount_cents, currency_code, status,
       provider_payment_id, captured_at, settled_at
     ) VALUES ('upi_pg_1', $1, 'D4U_PI_PG_1', 'invoice', $2, $3, 'payer@example.com',
       'paypal', 'pp_paypal_paypal', $4, 'usd', 'settled', 'CAP_PG_1',
       '2027-01-02T09:00:00Z', '2027-01-02T09:00:00Z')`,
    [TEST_ENV, pgInvRecord.payment_target_id, pgInvNo, pgInvRecord.amount_cents],
  )
  await pool.query(
    `UPDATE public.d4u_invoice
        SET status = 'paid', captured_cents = amount_cents, paid_intent_id = 'upi_pg_1',
            paid_at = '2027-01-02T09:00:00Z', completed_at = '2027-01-02T09:30:00Z',
            paid_provider_id = 'pp_paypal_paypal', paid_channel = 'paypal',
            paid_transaction_id = 'CAP_PG_1', updated_at = '2027-01-02T09:30:00Z'
      WHERE id = $1`,
    [pgInvRecord.id],
  )

  // 1) CRM get_order_status: GET, POST JSON, POST application/x-www-form-urlencoded, AND gzip -> 415
  const statusGet = await fetch(`${baseUrl}/wp-json/cus365d/v1/get_order_status?order_ids=250010,${pgInvNo},999999`)
  assert.equal(statusGet.status, 200)
  assert.equal(statusGet.headers.get('x-express-fallback'), null)
  const statusGetBody = await statusGet.json() as any
  assert.equal(statusGetBody.success, true)
  assert.equal(statusGetBody.data['250010'].status, 'pending')
  assert.equal(statusGetBody.data['250010'].source_type, 'CRM')
  assert.equal(statusGetBody.data[pgInvNo].status, 'completed')
  assert.equal(statusGetBody.data[pgInvNo].source_type, 'CRM')
  assert.equal(statusGetBody.data['999999'].exists, false)

  const statusForm = await fetch(`${baseUrl}/wp-json/cus365d/v1/get_order_status`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `order_ids=250010,${pgInvNo}`,
  })
  assert.equal(statusForm.status, 200)
  assert.equal((await statusForm.json() as any).data[pgInvNo].status, 'completed')

  const statusGzip = await fetch(`${baseUrl}/wp-json/cus365d/v1/get_order_status`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    body: JSON.stringify({ order_ids: ['250010'] }),
  })
  assert.equal(statusGzip.status, 415)

  // 2) WP Login (GET, MFA rejected, valid login -> pairing cookie -> nonce -> wp-admin -> authorize-application.php)
  const loginPage = await fetch(`${baseUrl}/wp-login.php`)
  assert.equal(loginPage.status, 200)
  assert.match(loginPage.headers.get('content-type') || '', /text\/html/i)

  const mfaLogin = await fetch(`${baseUrl}/wp-login.php`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'accept-language': 'en' },
    body: new URLSearchParams({ log: mfaStaffEmail, pwd: mfaStaffPass }).toString(),
    redirect: 'manual',
  })
  assert.equal(mfaLogin.status, 200)
  const mfaHtml = await mfaLogin.text()
  assert.match(mfaHtml, /id="login_error"/)
  assert.match(mfaHtml, /classList\.add\('shake'\)/)

  const okLogin = await fetch(`${baseUrl}/wp-login.php`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ log: staffEmail, pwd: staffPass }).toString(),
    redirect: 'manual',
  })
  assert.equal(okLogin.status, 302)
  assert.equal(okLogin.headers.get('location'), `${TEST_ORIGIN}/wp-admin/`)
  const pairingCookie = (okLogin.headers.get('set-cookie') || '').split(';')[0]
  assert.match(pairingCookie, /^__Host-woo-mobile-login=/)

  const nonceRes = await fetch(`${baseUrl}/wp-admin/admin-ajax.php?action=rest-nonce`, {
    headers: { cookie: pairingCookie },
  })
  assert.equal(nonceRes.status, 200)
  const nonce = (await nonceRes.text()).trim()
  assert.match(nonce, /^[a-f0-9]{64}$/)

  const adminPageRes = await fetch(`${baseUrl}/wp-admin`, { headers: { cookie: pairingCookie } })
  assert.equal(adminPageRes.status, 200)
  assert.match(await adminPageRes.text(), /Paired Woo devices/)

  // Authorize application (GET consent cookie + POST 302 Location callback)
  const appId = randomUUID()
  const approvalGet = await fetch(
    `${baseUrl}/wp-admin/authorize-application.php?app_name=Woo+iOS&app_id=${appId}&success_url=${encodeURIComponent('woocommerce://application-password')}`,
  )
  assert.equal(approvalGet.status, 200)
  const consentCookie = (approvalGet.headers.get('set-cookie') || '').split(';')[0]
  const approvalHtml = await approvalGet.text()
  const csrfMatch = /name="csrf" value="([a-f0-9]{64})"/.exec(approvalHtml)
  assert.ok(csrfMatch, 'Expected CSRF token in approval HTML')

  const approvalPost = await fetch(`${baseUrl}/wp-admin/authorize-application.php`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: consentCookie },
    body: new URLSearchParams({
      log: staffEmail,
      pwd: staffPass,
      app_name: 'Woo iOS',
      app_id: appId,
      success_url: 'woocommerce://application-password',
      csrf: csrfMatch[1],
    }).toString(),
    redirect: 'manual',
  })
  assert.equal(approvalPost.status, 302)
  const callbackLoc = approvalPost.headers.get('location') || ''
  assert.ok(callbackLoc.startsWith('woocommerce://application-password?'), `Unexpected Location: ${callbackLoc}`)
  const callbackParams = new URLSearchParams(callbackLoc.split('?')[1])
  const appPassword = callbackParams.get('password')!
  assert.match(appPassword, /^[a-f0-9]{80}$/)
  const basicAuth = 'Basic ' + Buffer.from(`${staffEmail}:${appPassword}`).toString('base64')

  // WP REST users/me & application-passwords CRUD
  const meRes = await fetch(`${baseUrl}/wp-json/wp/v2/users/me`, { headers: { authorization: basicAuth } })
  assert.equal(meRes.status, 200)
  assert.equal((await meRes.json() as any).email, staffEmail)

  const listPwRes = await fetch(`${baseUrl}/wp-json/wp/v2/users/me/application-passwords`, {
    headers: { cookie: pairingCookie, 'x-wp-nonce': nonce },
  })
  assert.equal(listPwRes.status, 200)
  assert.equal((await listPwRes.json() as any[]).length, 1)

  const createPwRes = await fetch(`${baseUrl}/wp-json/wp/v2/users/me/application-passwords`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: pairingCookie, 'x-wp-nonce': nonce },
    body: JSON.stringify({ name: 'Woo Android Tablet' }),
  })
  assert.equal(createPwRes.status, 201)
  const createdPw = await createPwRes.json() as any
  assert.ok(createdPw.uuid)

  const deletePwRes = await fetch(`${baseUrl}/wp-json/wp/v2/users/me/application-passwords/${createdPw.uuid}`, {
    method: 'DELETE',
    headers: { cookie: pairingCookie, 'x-wp-nonce': nonce },
  })
  assert.equal(deletePwRes.status, 200)
  assert.equal((await deletePwRes.json() as any).deleted, true)

  // 3) Discovery, settings, system_status, totals, XML-RPC
  const wpJsonRes = await fetch(`${baseUrl}/wp-json`)
  assert.equal(wpJsonRes.status, 200)
  assert.ok((await wpJsonRes.json() as any).namespaces.includes('wc/v3'))

  for (const path of [
    '/wp-json/wc/v3/system_status',
    '/wp-json/wc/v3/settings/general',
    '/wp-json/wc/v3/settings/wc_admin',
    '/wp-json/wc/v3/settings/wc_admin/woocommerce_date_type',
    '/wp-json/wc-admin/onboarding/tasks',
    '/wp-json/wc/v3/reports/orders/totals',
  ]) {
    const r = await fetch(`${baseUrl}${path}`, { headers: { authorization: basicAuth } })
    assert.equal(r.status, 200, `Expected 200 on ${path}`)
    assert.equal(r.headers.get('x-express-fallback'), null)
  }

  const xmlGet = await fetch(`${baseUrl}/xmlrpc.php`)
  assert.equal(xmlGet.status, 405)
  assert.equal(xmlGet.headers.get('allow'), 'POST')

  const xmlHelloBody = '<?xml version="1.0"?><methodCall><methodName>demo.sayHello</methodName></methodCall>'
  for (const xmlType of ['text/xml', 'application/xml']) {
    const xmlOk = await fetch(`${baseUrl}/xmlrpc.php`, {
      method: 'POST',
      headers: { 'content-type': xmlType },
      body: xmlHelloBody,
    })
    assert.equal(xmlOk.status, 200, `Expected 200 for ${xmlType}`)
    assert.match(await xmlOk.text(), /Hello!/)
  }

  // P0-6: Valid XML payload with text/plain or application/json MUST NOT execute demo.sayHello
  // or return 400 JSON — must return HTTP 200 text/xml with XML-RPC fault -32700 (Express parity)
  for (const nonXmlType of ['text/plain', 'application/json']) {
    const xmlReject = await fetch(`${baseUrl}/xmlrpc.php`, {
      method: 'POST',
      headers: { 'content-type': nonXmlType },
      body: xmlHelloBody,
    })
    assert.equal(xmlReject.status, 200, `Expected HTTP 200 XML fault for ${nonXmlType}`)
    assert.match(xmlReject.headers.get('content-type') || '', /text\/xml/i)
    const xmlRejectText = await xmlReject.text()
    assert.match(xmlRejectText, /-32700/)
    assert.equal(xmlRejectText.includes('Hello!'), false, `${nonXmlType} must never execute XML-RPC method`)
  }

  const xmlBlogs = await fetch(`${baseUrl}/xmlrpc.php`, {
    method: 'POST',
    headers: { 'content-type': 'application/xml' },
    body: `<?xml version="1.0"?><methodCall><methodName>wp.getUsersBlogs</methodName><params><param><value><string>${staffEmail}</string></value></param><param><value><string>${appPassword}</string></value></param></params></methodCall>`,
  })
  assert.equal(xmlBlogs.status, 200)
  assert.match(await xmlBlogs.text(), /365D4U/)

  // P0-5: PHP/qs bracket arrays, indexed arrays, mixed scalar+bracket, and >1000 param 413
  const statusBracketForm = await fetch(`${baseUrl}/wp-json/cus365d/v1/get_order_status`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `order_ids[]=250010&order_ids[]=${pgInvNo}`,
  })
  assert.equal(statusBracketForm.status, 200)
  const statusBracketJson = await statusBracketForm.json() as any
  assert.equal(statusBracketJson.data['250010'].status, 'pending')
  assert.equal(statusBracketJson.data[pgInvNo].status, 'completed')

  const statusIndexedGet = await fetch(
    `${baseUrl}/wp-json/cus365d/v1/get_order_status?order_ids[0]=250010&order_ids[1]=${pgInvNo}`,
  )
  assert.equal(statusIndexedGet.status, 200)
  const statusIndexedJson = await statusIndexedGet.json() as any
  assert.equal(statusIndexedJson.data['250010'].exists, true)
  assert.equal(statusIndexedJson.data[pgInvNo].exists, true)

  const prodIndexed = await fetch(`${baseUrl}/wp-json/wc/v3/products?include[0]=7701&include[1]=7702`, {
    headers: { authorization: basicAuth },
  })
  assert.equal(prodIndexed.status, 200)
  assert.deepEqual(((await prodIndexed.json()) as any[]).map(p => p.id), [7701, 7702])

  const prodMixed = await fetch(`${baseUrl}/wp-json/wc/v3/products?include=7701&include[]=7702`, {
    headers: { authorization: basicAuth },
  })
  assert.equal(prodMixed.status, 200)
  assert.deepEqual(((await prodMixed.json()) as any[]).map(p => p.id), [7701, 7702])

  const tooManyParams = Array.from({ length: 1001 }, (_, i) => `k${i}=1`).join('&')
  const status413 = await fetch(`${baseUrl}/wp-json/cus365d/v1/get_order_status`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: tooManyParams,
  })
  assert.equal(status413.status, 413)

  // 4) Pure-PG GET /wp-json/wc/v3/products (prices, sale_price, stock_quantity, variable variations)
  const prodRes = await fetch(`${baseUrl}/wp-json/wc/v3/products?include=7701,7702`, {
    headers: { authorization: basicAuth },
  })
  assert.equal(prodRes.status, 200)
  assert.equal(prodRes.headers.get('x-wp-total'), '2')
  assert.equal(prodRes.headers.get('x-wp-totalpages'), '1')
  const products = await prodRes.json() as any[]
  assert.equal(products.length, 2)
  assert.equal(products[0].id, 7701)
  assert.equal(products[0].sku, 'SKU-RING-7')
  assert.equal(products[0].price, '249.00')
  assert.equal(products[0].regular_price, '299.00')
  assert.equal(products[0].sale_price, '249.00')
  assert.equal(products[0].on_sale, true)
  assert.equal(products[0].manage_stock, true)
  assert.equal(products[0].stock_quantity, 5) // stocked 7 - reserved 2
  assert.equal(products[0].stock_status, 'instock')
  assert.equal(products[1].id, 7702)
  assert.equal(products[1].type, 'variable')
  assert.equal(products[1].price, '120.00')
  assert.deepEqual(products[1].variations, [8802, 8803])

  // 5) GET /wp-json/wc/v3/orders (modified_after, summaryOnly, X-WP-Total, bracket array include[]), detail & notes
  const ordersList = await fetch(
    `${baseUrl}/wp-json/wc/v3/orders?modified_after=2027-01-01T12:00:00Z&include[]=250011&include[]=${pgInvNo}`,
    { headers: { authorization: basicAuth } },
  )
  assert.equal(ordersList.status, 200)
  assert.equal(ordersList.headers.get('x-wp-total'), '2')
  assert.equal(ordersList.headers.get('x-wp-totalpages'), '1')
  const listedOrders = await ordersList.json() as any[]
  assert.equal(listedOrders.length, 2)

  const summaryOrders = await fetch(
    `${baseUrl}/wp-json/wc/v3/orders?_fields=id,date_created_gmt,date_modified_gmt`,
    { headers: { authorization: basicAuth } },
  )
  assert.equal(summaryOrders.status, 200)
  const summaries = await summaryOrders.json() as any[]
  assert.ok(summaries.length >= 3)
  assert.deepEqual(Object.keys(summaries[0]).sort(), ['date_created_gmt', 'date_modified_gmt', 'id'])

  const shopDetail = await fetch(`${baseUrl}/wp-json/wc/v3/orders/250011`, {
    headers: { authorization: basicAuth },
  })
  assert.equal(shopDetail.status, 200)
  const shopOrder = await shopDetail.json() as any
  assert.equal(shopOrder.total, '249.00')
  assert.equal(shopOrder.total_tax, '12.00')
  assert.equal(shopOrder.discount_total, '5.00')
  assert.equal(shopOrder.shipping_total, '15.00')
  assert.equal(shopOrder.line_items[0].sku, 'SKU-RING-7')

  const pgDetail = await fetch(`${baseUrl}/wp-json/wc/v3/orders/${pgInvNo}`, {
    headers: { authorization: basicAuth },
  })
  assert.equal(pgDetail.status, 200)
  assert.equal((await pgDetail.json() as any).status, 'completed')

  const pgNotes = await fetch(`${baseUrl}/wp-json/wc/v3/orders/${pgInvNo}/notes`, {
    headers: { authorization: basicAuth },
  })
  assert.equal(pgNotes.status, 200)
  assert.ok((await pgNotes.json() as any[]).some(n => n.note.includes('PG invoice note')))

  // 6) Analytics & leaderboards
  for (const path of [
    '/wp-json/wc-analytics/reports/orders/stats?after=2027-01-01T00:00:00&before=2027-01-03T23:59:59&interval=day',
    '/wp-json/wc-analytics/reports/revenue/stats?after=2027-01-01T00:00:00&before=2027-01-03T23:59:59&interval=day',
    '/wp-json/wc-analytics/reports/products?after=2027-01-01T00:00:00&before=2027-01-03T23:59:59',
    '/wp-json/wc-analytics/leaderboards?after=2027-01-01T00:00:00&before=2027-01-03T23:59:59',
    '/wp-json/wc-analytics/leaderboards/products?after=2027-01-01T00:00:00&before=2027-01-03T23:59:59',
  ]) {
    const r = await fetch(`${baseUrl}${path}`, { headers: { authorization: basicAuth } })
    assert.equal(r.status, 200, `Expected 200 on ${path}`)
  }

  // 7) Dual switches: WOO_MOBILE_ENABLED=false blocks mobile endpoints (404 rest_no_route)
  //    while preserving CRM get_order_status & service-key wc/v3/orders!
  process.env.WOO_MOBILE_ENABLED = 'false'
  for (const [method, path, body] of [
    ['GET', '/wp-json', undefined],
    ['POST', '/wp-login.php', 'log=x&pwd=y'],
    ['POST', '/xmlrpc.php', '<methodCall/>'],
    ['GET', '/wp-json/wc/v3/products', undefined],
  ] as const) {
    const r = await fetch(`${baseUrl}${path}`, {
      method,
      headers: body ? { 'content-type': 'application/x-www-form-urlencoded' } : {},
      body,
    })
    assert.equal(r.status, 404, `WOO_MOBILE_ENABLED=false must 404 on ${method} ${path}`)
    assert.equal((await r.json() as any).code, 'rest_no_route')
  }
  const crmStillWorks = await fetch(`${baseUrl}/wp-json/cus365d/v1/get_order_status?order_ids=${pgInvNo}`)
  assert.equal(crmStillWorks.status, 200)
  const svcAuth = 'Basic ' + Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64')
  const svcOrders = await fetch(`${baseUrl}/wp-json/wc/v3/orders`, { headers: { authorization: svcAuth } })
  assert.equal(svcOrders.status, 200)

  // Deferred write route (auto_create_order) ALWAYS hits Express fallback, never Fastify
  const beforeFallbackCount = fallbackHits.length
  const createFallback = await fetch(`${baseUrl}/wp-json/cus365d/v1/auto_create_order`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Test', amount: '10', crm_id: '1' }),
  })
  assert.equal(createFallback.status, 299)
  assert.equal(createFallback.headers.get('x-express-fallback'), 'true')
  assert.equal(fallbackHits.length, beforeFallbackCount + 1)

  // 8) Kill switch FASTIFY_COPROCESS_ENABLED=false falls back cleanly to Express on migrated Woo routes
  process.env.WOO_MOBILE_ENABLED = 'true'
  process.env.FASTIFY_COPROCESS_ENABLED = 'false'
  const killSwitchRes = await fetch(`${baseUrl}/wp-json/cus365d/v1/get_order_status?order_ids=${pgInvNo}`)
  assert.equal(killSwitchRes.status, 299)
  assert.equal(killSwitchRes.headers.get('x-express-fallback'), 'true')
})

test('Step 3E zero-trigger PG 17 simulation: readiness preflight positive/negative, idempotent drop SQL, full d4u_invoice lifecycle audit (0 PII), analytics date_completed, and recovery job switch', async t => {
  const cluster = startIsolatedPg17()
  const pool = new Pool({ connectionString: cluster.url })
  const prevEnv = { ...process.env }

  t.after(async () => {
    process.env = prevEnv
    await closeSharedPools()
    await pool.end()
    cluster.stop()
  })

  await seedFullPg17Schema(pool)

  process.env.DATABASE_URL = cluster.url
  process.env.BUSINESS_ENVIRONMENT = TEST_ENV
  process.env.NODE_ENV = 'test'
  process.env.STOREFRONT_URL = TEST_ORIGIN
  process.env.COOKIE_SECRET = TEST_SECRET
  process.env.JWT_SECRET = TEST_SECRET
  process.env.INVOICE_EMAIL_ENABLED = 'true'
  process.env.INVOICE_EMAIL_DELIVERY_ENGINE = 'legacy'
  process.env.PAID_NOTIFICATIONS_ENABLED = 'true'
  process.env.PAID_NOTIFICATIONS_DELIVERY_ENGINE = 'legacy'
  process.env.PAID_NOTIFICATIONS_START_AT = '2026-01-01T00:00:00Z'

  // Seed an active legacy installment payment_session AND a recent legacy Medusa "order" invoice -> readiness MUST be false!
  await pool.query(`
    INSERT INTO public."order"(id, display_id, status, email, currency_code, metadata, created_at)
    VALUES ('ord_recent_legacy', 250101, 'pending', 'old@example.com', 'usd', '{"is_invoice":true}'::jsonb, now() - interval '2 hours');
    INSERT INTO public.payment_collection(id, amount, currency_code, status)
    VALUES ('pc_recent_inst', 100, 'usd', 'not_paid');
    INSERT INTO public.payment_session(id, payment_collection_id, provider_id, amount, currency_code, status, data, created_at, updated_at)
    VALUES ('ps_recent_inst', 'pc_recent_inst', 'pp_oceanpayment-klarna_oceanpayment', 100, 'usd', 'pending',
            '{"mode":"installment","invoice_number":"250101"}'::jsonb, now() - interval '1 hour', now() - interval '1 hour');
  `)

  const notReady = await checkTriggerDropReadiness(pool)
  assert.equal(notReady.ready, false)
  assert.equal(notReady.checks.find(c => c.id === 'core_audit_objects')?.ok, true)
  assert.equal(notReady.checks.find(c => c.id === 'active_legacy_installment_sessions')?.ok, false)
  assert.equal(notReady.checks.find(c => c.id === 'recent_legacy_order_invoices')?.ok, false)
  assert.equal(
    notReady.checks.find(c => c.id === 'installed_d4u_invoice_change_triggers')?.details.medusa_native_installed_count,
    10,
  )

  // Verify CLI exits with code 2 when not ready
  let cliExitCode = 0
  try {
    execFileSync('node', [
      join(BACKEND_ROOT, 'scripts/check-step3e-trigger-drop-readiness.mjs'),
      '--database-url',
      cluster.url,
    ], { stdio: 'pipe' })
  } catch (err: any) {
    cliExitCode = err.status
    const parsed = JSON.parse(String(err.stdout))
    assert.equal(parsed.ready, false)
  }
  assert.equal(cliExitCode, 2)

  // Clear active legacy session and age the legacy "order" invoice past 48h -> readiness MUST be true!
  await pool.query(`
    UPDATE public.payment_session SET status = 'captured', updated_at = now() WHERE id = 'ps_recent_inst';
    UPDATE public."order" SET created_at = now() - interval '72 hours' WHERE id = 'ord_recent_legacy';
  `)

  const readyReport = await checkTriggerDropReadiness(pool)
  assert.equal(readyReport.ready, true)
  const cliOut = execFileSync('node', [
    join(BACKEND_ROOT, 'scripts/check-step3e-trigger-drop-readiness.mjs'),
    '--database-url',
    cluster.url,
  ], { encoding: 'utf8' })
  assert.equal(JSON.parse(cliOut).ready, true)

  // Execute apps/backend/scripts/sql/drop-legacy-invoice-triggers.sql TWICE (idempotent!)
  const dropSql = readFileSync(join(BACKEND_ROOT, 'scripts/sql/drop-legacy-invoice-triggers.sql'), 'utf8')
  await pool.query(dropSql)
  await pool.query(dropSql)

  const postDropReport = await checkTriggerDropReadiness(pool)
  assert.equal(postDropReport.ready, true)
  const trigInfo = postDropReport.checks.find(c => c.id === 'installed_d4u_invoice_change_triggers')!
  assert.equal(trigInfo.details.medusa_native_installed_count, 0)
  assert.equal((trigInfo.details.content_record as any).installed, true)

  // Verify runtimePreflight's invoiceAuditHealthy passes with default LEGACY_INVOICE_TRIGGERS_REQUIRED=false
  assert.equal(await invoiceAuditHealthy(pool, {}), true)
  assert.equal(await invoiceAuditHealthy(pool, { LEGACY_INVOICE_TRIGGERS_REQUIRED: 'false' }), true)
  assert.equal(await invoiceAuditHealthy(pool, { LEGACY_INVOICE_TRIGGERS_REQUIRED: 'true' }), false)

  // Full d4u_invoice lifecycle in ZERO-trigger environment:
  // 1) Create -> 2) Update contact -> 3) Update payment policy -> 4) Enqueue & deliver invoice email
  // -> 5) Pay & capture (with payer PII) -> 6) Enqueue paid notifications -> 7) Manual refund
  const hexHash = (s: string) => createHash('sha256').update(s).digest('hex')
  const created = await createD4uInvoicePg(pool, {
    items: [{ title: 'Zero-Trigger Diamond Pendant', quantity: 1, unit_price: 250 }],
    email: 'staff-entered@example.com',
    note: 'Initial staff note',
    actor: 'staff_audit_tester',
    requestKey: hexHash('req-zt-1'),
    requestFingerprint: hexHash('fp-zt-1'),
    writeChannel: 'admin',
  })
  const inv1 = created.record!
  const display1 = String(inv1.display_id)

  const updatedContact = await updateD4uInvoiceContactPg(pool, inv1, {
    email: 'updated-recipient@example.com',
    note: 'Updated staff note',
    contact_version: inv1.contact_version,
  }, 'staff_audit_tester')

  const updatedPolicy = await updateD4uInvoicePaymentPolicyPg(pool, updatedContact, true, 'staff_audit_tester')

  // Enqueue & deliver invoice email (mocked SMTP delivery)
  const emailRecord = {
    order_id: updatedPolicy.id,
    display_id: updatedPolicy.display_id,
    contact_version: updatedPolicy.contact_version,
    invoice_email_enabled: true,
    invoice_email_recipient: updatedPolicy.email,
  }
  const emailView = {
    display_id: updatedPolicy.display_id,
    email: updatedPolicy.email,
    amount: updatedPolicy.amount,
    items: updatedPolicy.items,
    customer_note: updatedPolicy.customer_note,
    payment_url: TEST_ORIGIN + invoiceSharePath({ display_id: updatedPolicy.display_id, token: updatedPolicy.token }),
  }
  assert.equal(await enqueueInvoiceEmail(emailRecord, emailView), true)
  const mailFailures = await drainInvoiceEmails(async () => ({ accepted: true, message_id: 'msg-1' }), display1)
  assert.equal(mailFailures, 0)

  // Pay & capture via fulfillD4uInvoicePg (seed frozen payer PII in d4u_payment_contact + gateway evidence + intent)
  const secretPayerEmail = 'super-secret-payer-pii@example.com'
  const secretPayerStreet = '999 Private Mansion Blvd'
  const secretPayerPhone = '+13105559876'
  const intentId = 'upi_zero_trig_1'
  const intentNo = 'D4U_PI_ZERO_TRIG_1'
  const leaseToken = 'lease_zero_trig_1'
  const paidAt = new Date('2027-01-02T10:15:00Z')
  await pool.query(
    `INSERT INTO public.d4u_payment_gateway_evidence (
       business_env, gateway_family, psp_transaction_id, target_type, target_ref,
       session_id, amount_minor, currency_code, allocation_status
     ) VALUES ($1, 'paypal', 'PP_CAP_ZT_1', 'invoice', $2, $3, $4, 'usd', 'allocated')`,
    [TEST_ENV, updatedPolicy.payment_target_id, intentNo, updatedPolicy.amount_cents],
  )
  await pool.query(
    `INSERT INTO public.d4u_payment_contact (
       id, business_env, target_type, target_id, provider_id, session_id, collection_id, payment_version, contact_json
     ) VALUES ('fc_zt_1', $1, 'invoice', $2, 'pp_paypal_paypal', $3, $4, $5, $6::jsonb)`,
    [
      TEST_ENV,
      updatedPolicy.payment_target_id,
      intentNo,
      'd4u_inv:' + updatedPolicy.id,
      String(updatedPolicy.payment_version),
      JSON.stringify({
        customer_id: null,
        owner_email: updatedPolicy.email,
        email: secretPayerEmail,
        currency_code: 'usd',
        amount: '250.00',
        shipping_address: {
          first_name: 'Secret',
          last_name: 'Payer',
          address_1: secretPayerStreet,
          city: 'Beverly Hills',
          province: 'CA',
          postal_code: '90210',
          country_code: 'us',
          phone: secretPayerPhone,
        },
        billing_address: {
          first_name: 'Secret',
          last_name: 'Payer',
          address_1: secretPayerStreet,
          city: 'Beverly Hills',
          province: 'CA',
          postal_code: '90210',
          country_code: 'us',
          phone: secretPayerPhone,
        },
      }),
    ],
  )
  await pool.query(
    `INSERT INTO public.d4u_payment_intent (
       id, business_env, intent_no, gateway_order_no, target_type, target_id, target_display_ref,
       payer_email, channel, provider_id, amount_cents, currency_code, status,
       provider_session_id, provider_payment_id, recovery_lease_token, captured_at, plan_json
     ) VALUES ($1, $2, $3, '654321', 'invoice', $4, $5, $6, 'paypal', 'pp_paypal_paypal', $7, 'usd',
       'captured_pending_fulfillment', 'PP_ORD_ZT_1', 'PP_CAP_ZT_1', $8, $9,
       jsonb_build_object('paymentVersion', $10::int, 'targetOrderId', NULL))`,
    [
      intentId,
      TEST_ENV,
      intentNo,
      updatedPolicy.payment_target_id,
      display1,
      secretPayerEmail,
      updatedPolicy.amount_cents,
      leaseToken,
      paidAt.toISOString(),
      updatedPolicy.payment_version,
    ],
  )

  const fulfilled = await fulfillD4uInvoicePg(
    pool,
    {
      id: intentId,
      intent_no: intentNo,
      target_type: 'invoice',
      target_id: updatedPolicy.payment_target_id,
      target_display_ref: display1,
      channel: 'paypal',
      provider_id: 'pp_paypal_paypal',
      amount_cents: updatedPolicy.amount_cents,
      currency_code: 'usd',
      status: 'captured_pending_fulfillment',
      provider_session_id: 'PP_ORD_ZT_1',
      provider_payment_id: 'PP_CAP_ZT_1',
      recovery_lease_token: leaseToken,
      captured_at: paidAt.toISOString(),
      plan_json: { paymentVersion: updatedPolicy.payment_version, targetOrderId: null },
    } as any,
    { id: updatedPolicy.id, payment_target_id: updatedPolicy.payment_target_id },
  )
  assert.equal(fulfilled.orderId, updatedPolicy.id)
  await pool.query(
    `UPDATE public.d4u_payment_intent SET status = 'settled', settled_at = $2 WHERE id = $1`,
    [intentId, paidAt.toISOString()],
  )

  // Enqueue paid notifications for d4u_invoice (writes payment_notification audit entries with 0 payer PII!)
  await enqueuePaidOrder(null, updatedPolicy.id, pool)

  // Record manual refund
  const refundRes = await recordD4uInvoiceManualRefundPg(pool, {
    invoiceId: updatedPolicy.id,
    idempotencyKey: 'refund-zt-1',
    amountCents: 5000,
    refundChannel: 'paypal_manual',
    reason: 'Partial courtesy adjustment',
    externalRefundRef: 'REF_EXT_1',
    recordedBy: 'staff_audit_tester',
    refundedAt: '2027-01-02T11:00:00Z',
  })
  assert.equal(refundRes.replayed, false)

  // Void a second d4u_invoice
  const created2 = await createD4uInvoicePg(pool, {
    items: [{ title: 'Voidable Ring', quantity: 1, unit_price: 90 }],
    actor: 'staff_audit_tester',
    requestKey: hexHash('req-zt-2'),
    requestFingerprint: hexHash('fp-zt-2'),
    writeChannel: 'admin',
  })
  const inv2 = created2.record!
  await voidD4uInvoicePg(pool, inv2, 'staff_audit_tester')

  // Verify complete audit timeline via invoiceHistory AND paymentBillDetail
  const history1 = await invoiceHistory(display1)
  const ops1 = history1.events.map((e: any) => `${e.source}:${e.operation}`)
  for (const expected of [
    'd4u_invoice:CREATE',
    'd4u_invoice:CONTACT_UPDATED',
    'd4u_invoice:PAYMENT_POLICY_UPDATED',
    'invoice_email:ENQUEUED',
    'invoice_email:SENT',
    'd4u_invoice:PAYMENT_CAPTURED',
    'payment_notification:ENQUEUED',
    'd4u_invoice_refund:MANUAL_REFUND_RECORDED',
  ]) {
    assert.ok(ops1.includes(expected), `Missing audit event ${expected} in [${ops1.join(', ')}]`)
  }

  const history2 = await invoiceHistory(String(inv2.display_id))
  const ops2 = history2.events.map((e: any) => `${e.source}:${e.operation}`)
  assert.ok(ops2.includes('d4u_invoice:CREATE'))
  assert.ok(ops2.includes('d4u_invoice:VOIDED'))

  // Verify ZERO payer PII leaked into d4u_invoice_audit!
  const { rows: auditRows } = await pool.query(`SELECT * FROM public.d4u_invoice_audit`)
  const serializedAudit = JSON.stringify(auditRows)
  assert.equal(serializedAudit.includes(secretPayerEmail), false, 'Payer email MUST NOT leak into d4u_invoice_audit')
  assert.equal(serializedAudit.includes(secretPayerStreet), false, 'Payer street MUST NOT leak into d4u_invoice_audit')
  assert.equal(serializedAudit.includes(secretPayerPhone), false, 'Payer phone MUST NOT leak into d4u_invoice_audit')

  // Verify paymentBillDetail & invoiceStaffDetail timeline & receipt times in zero-trigger DB
  const access = await billAccess({
    auth_context: { actor_type: 'user', actor_id: 'staff_audit_tester' },
    staff_grant: {
      enabled: true,
      super_admin: true,
      pages: ['invoices', 'orders', 'payment-bills'],
      create_invoices: true,
      manage_payment_limit: true,
    },
  })
  const detail = await paymentBillDetail(access, { source: 'medusa_invoice', ref: display1 })
  assert.ok(detail.audit_history.some(h => h.operation === 'CREATE'))
  assert.ok(detail.audit_history.some(h => h.operation === 'PAYMENT_CAPTURED'))
  assert.ok(detail.audit_history.some(h => h.operation === 'MANUAL_REFUND_RECORDED'))
  assert.ok(detail.audit_history.some(h => h.source === 'invoice_email' && h.operation === 'SENT'))
  assert.ok(detail.audit_history.some(h => h.source === 'payment_notification'))
  assert.equal(detail.receipt_events.some(e => e.state === 'captured' && e.created_at === paidAt.toISOString()), true)

  const staffDetail = await invoiceStaffDetail(null, display1)
  assert.equal(staffDetail.invoice.paid_at, paidAt.toISOString())
  assert.equal(staffDetail.refunded_amount, 50)

  // Verify wooMobileStats date_completed works 100% accurately without DB triggers
  const completedStats = await wooMobileStats(
    { after: '2027-01-02T00:00:00', before: '2027-01-02T23:59:59', interval: 'day', date_type: 'date_completed' },
    undefined,
    'UTC',
    new Date('2027-01-02T18:00:00Z'),
  )
  assert.equal(completedStats.totals.orders_count, 1)
  assert.equal(completedStats.totals.gross_sales, 250)
  assert.equal(completedStats.totals.refunds, 50)
  assert.equal(completedStats.totals.total_sales, 200)

  // Verify invoice-installment-recovery retirement switch silently skips when false/0
  const poisonContainer = {
    resolve() {
      throw new Error('Must not touch container when LEGACY_INVOICE_INSTALLMENT_RECOVERY_ENABLED=false')
    },
  } as any
  process.env.LEGACY_INVOICE_INSTALLMENT_RECOVERY_ENABLED = 'false'
  await runInstallmentRecovery(poisonContainer)
  process.env.LEGACY_INVOICE_INSTALLMENT_RECOVERY_ENABLED = '0'
  await runInstallmentRecovery(poisonContainer)

  // P1-2: lookbackHours validation rejects fractional/non-positive values
  await assert.rejects(() => checkTriggerDropReadiness(pool, { lookbackHours: 0.5 }), RangeError)
  await assert.rejects(() => checkTriggerDropReadiness(pool, { lookbackHours: 0 }), RangeError)
  await assert.rejects(() => checkTriggerDropReadiness(pool, { lookbackHours: -2 }), RangeError)
  let badCliExit = 0
  try {
    execFileSync('node', [
      join(BACKEND_ROOT, 'scripts/check-step3e-trigger-drop-readiness.mjs'),
      '--database-url',
      cluster.url,
      '--lookback-hours',
      '0.5',
    ], { stdio: 'pipe' })
  } catch (err: any) {
    badCliExit = err.status
  }
  assert.equal(badCliExit, 1)
})

test('Step 3E P0-1 & P0-2/P0-3/P0-4 regressions on isolated PG 17: outbox fault/tx isolation, SAVEPOINT protection, minimal audit schema, and exact Medusa 2.23.2 order totals math', async t => {
  const cluster = startIsolatedPg17()
  const pool = new Pool({ connectionString: cluster.url })
  const prevEnv = { ...process.env }

  t.after(async () => {
    process.env = prevEnv
    await closeSharedPools()
    await pool.end()
    cluster.stop()
  })

  await seedFullPg17Schema(pool)
  process.env.DATABASE_URL = cluster.url
  process.env.BUSINESS_ENVIRONMENT = TEST_ENV

  // --- P0-1(a): Batch delivery continues when onSettled audit throws on item 1 ---
  const key1 = 'invoice-mail:test:250501:customer:a'
  const key2 = 'invoice-mail:test:250502:customer:b'
  const makeMailRow = (id: string, key: string, num: string) => [
    id,
    key,
    JSON.stringify({
      environment: 'test',
      channel: 'customer',
      order_id: 'inv_' + num,
      invoice_number: num,
      recipient: 'buyer@example.com',
      state: 'pending',
      attempts: 0,
      next_at: new Date(Date.now() - 60_000).toISOString(),
      message_id: createHash('sha256').update(key).digest('hex'),
      mail: { subject: 'Invoice ' + num, html: '<p>Pay</p>' },
    }),
  ]
  await pool.query(
    `INSERT INTO public.d4u_content_record(id, key, payload) VALUES ($1, $2, $3::jsonb), ($4, $5, $6::jsonb)`,
    [...makeMailRow('im_p01_1', key1, '250501'), ...makeMailRow('im_p01_2', key2, '250502')],
  )
  let deliveredCount = 0
  let auditCalls = 0
  const batchFailures = await drainMailOutbox(pool, {
    prefix: 'invoice-mail',
    environment: 'test',
    verify: async () => null,
    deliver: async () => {
      deliveredCount++
      return { accepted: true }
    },
    onSettled: async () => {
      auditCalls++
      throw Object.assign(new Error('Simulated audit DB outage'), { code: '57P01' })
    },
  })
  assert.equal(batchFailures, 0)
  assert.equal(deliveredCount, 2, 'Audit error on item 1 must NOT abort item 2 delivery')
  assert.equal(auditCalls, 2)
  const { rows: mailStates } = await pool.query(
    `SELECT id, payload->>'state' AS state FROM public.d4u_content_record WHERE id IN ('im_p01_1','im_p01_2') ORDER BY id`,
  )
  assert.deepEqual(mailStates, [
    { id: 'im_p01_1', state: 'sent' },
    { id: 'im_p01_2', state: 'sent' },
  ])

  // --- P0-1(b): SmtpUnknown (uncertain) commits state + d4u_notification_review EVEN IF onSettled throws ---
  const paidKey = 'paid-notification:test:ord_p01_u:email'
  await pool.query(
    `INSERT INTO public.d4u_content_record(id, key, payload) VALUES ($1, $2, $3::jsonb)`,
    [
      'pn_p01_uncertain',
      paidKey,
      JSON.stringify({
        environment: 'test',
        channel: 'email',
        order_id: 'ord_p01_u',
        order_no: '250503',
        email: 'ops@365d4u.com',
        state: 'pending',
        attempts: 0,
        next_at: new Date(Date.now() - 60_000).toISOString(),
        message_id: createHash('sha256').update(paidKey).digest('hex'),
        email_body: { subject: 'Paid', html: '<p>Paid</p>' },
      }),
    ],
  )
  const uncertainFailures = await drainMailOutbox(pool, {
    prefix: 'paid-notification',
    environment: 'test',
    recordId: 'pn_p01_uncertain',
    verify: async () => null,
    deliver: async () => {
      throw new SmtpUnknown('SMTP_UNCONFIRMED', { code: 'ETIMEDOUT' })
    },
    onSettled: async () => {
      throw Object.assign(new Error('Simulated audit failure after SmtpUnknown'), { code: '42703' })
    },
  })
  assert.equal(uncertainFailures, 1)
  const { rows: [uncertainRow] } = await pool.query(
    `SELECT payload->>'state' AS state FROM public.d4u_content_record WHERE id = 'pn_p01_uncertain'`,
  )
  assert.equal(uncertainRow.state, 'uncertain', 'uncertain state must remain committed')
  const { rows: reviewRows } = await pool.query(
    `SELECT job, source_id, reason FROM public.d4u_notification_review WHERE source_id = 'pn_p01_uncertain'`,
  )
  assert.equal(reviewRows.length, 1, 'reviewNotification row must remain committed and not rolled back')

  // --- P0-1(c): SAVEPOINT protects outer transaction from 25P02 when audit insert fails ---
  await pool.query(`
    CREATE OR REPLACE FUNCTION d4u_test_boom_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.invoice_number = '999888' THEN RAISE EXCEPTION 'injected audit fault'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER d4u_test_boom_audit BEFORE INSERT ON public.d4u_invoice_audit
      FOR EACH ROW EXECUTE FUNCTION d4u_test_boom_audit();
  `)
  const txClient = await pool.connect()
  try {
    await txClient.query('BEGIN')
    const ok = await recordInvoiceAuditBestEffort(
      txClient,
      { invoiceId: 'inv_sp', invoiceNumber: '999888', source: 'invoice_email', operation: 'ENQUEUED' },
      { inTransaction: true, label: 'savepoint-test' },
    )
    assert.equal(ok, false)
    const alive = await txClient.query('SELECT 1 AS alive')
    assert.equal(alive.rows[0].alive, 1, 'Outer transaction must stay healthy (no 25P02 aborted state)')
    await txClient.query('COMMIT')
  } finally {
    txClient.release()
    await pool.query(`DROP TRIGGER IF EXISTS d4u_test_boom_audit ON public.d4u_invoice_audit; DROP FUNCTION IF EXISTS d4u_test_boom_audit();`)
  }

  // --- P0-1(d): recordInvoiceAudit adapts cleanly to minimal d4u_invoice_audit (no actor, no before_value, no event_key index) ---
  await pool.query(`DROP TABLE public.d4u_invoice_audit; CREATE TABLE public.d4u_invoice_audit(invoice_number text, source text, operation text, after_value jsonb, event_key text);`)
  assert.equal(
    await recordInvoiceAudit(pool, {
      invoiceId: 'inv_min',
      invoiceNumber: '250599',
      source: 'invoice_email',
      operation: 'SENT',
      actor: 'invoice_email',
      afterValue: { state: 'sent' },
      eventKey: 'min-key-1',
    }),
    true,
  )
  assert.equal(
    await recordInvoiceAudit(pool, {
      invoiceId: 'inv_min',
      invoiceNumber: '250599',
      source: 'invoice_email',
      operation: 'SENT',
      actor: 'invoice_email',
      afterValue: { state: 'sent' },
      eventKey: 'min-key-1',
    }),
    false,
    'Duplicate eventKey must still deduplicate when partial unique index is absent',
  )

  // --- P0-2 / P0-3 / P0-4: All 5 exact Medusa 2.23.2 totals comparison cases (zero summary override!) ---
  // Case 1 (P0-2): Version 2 order; v1 discount 10 + v2 discount 10 -> only v2 discount 10 counts -> total 90, discount 10
  await pool.query(`
    INSERT INTO public."order"(id, display_id, version, status, currency_code) VALUES ('ord_t_v2', 250601, 2, 'pending', 'usd');
    INSERT INTO public.order_line_item(id, title, unit_price, is_tax_inclusive) VALUES ('li_t_v2', 'Item V2', 100, false);
    INSERT INTO public.order_item(id, order_id, item_id, quantity, unit_price, version) VALUES ('oi_t_v2', 'ord_t_v2', 'li_t_v2', 1, 100, 2);
    INSERT INTO public.order_line_item_adjustment(id, item_id, amount, is_tax_inclusive, version) VALUES
      ('adj_v1', 'li_t_v2', 10, false, 1),
      ('adj_v2', 'li_t_v2', 10, false, 2);
  `)
  const snap1 = (await loadLegacyInvoiceOrderSnapshotPg(pool, 'ord_t_v2'))!
  assert.equal(snap1.items[0].total, 90)
  assert.equal(snap1.discount_total, 10)
  assert.equal(snap1.total, 90)

  // Case 2 (P0-3a): Price 100, tax 10%, pre-tax discount 10 -> total 99, tax 9, discount_total 11
  await pool.query(`
    INSERT INTO public."order"(id, display_id, version, status, currency_code) VALUES ('ord_t_pre', 250602, 1, 'pending', 'usd');
    INSERT INTO public.order_line_item(id, title, unit_price, is_tax_inclusive) VALUES ('li_t_pre', 'Item PreTax', 100, false);
    INSERT INTO public.order_item(id, order_id, item_id, quantity, unit_price, version) VALUES ('oi_t_pre', 'ord_t_pre', 'li_t_pre', 1, 100, 1);
    INSERT INTO public.order_line_item_tax_line(id, item_id, rate) VALUES ('tl_t_pre', 'li_t_pre', 10);
    INSERT INTO public.order_line_item_adjustment(id, item_id, amount, is_tax_inclusive, version) VALUES ('adj_t_pre', 'li_t_pre', 10, false, 1);
  `)
  const snap2 = (await loadLegacyInvoiceOrderSnapshotPg(pool, 'ord_t_pre'))!
  assert.equal(snap2.items[0].total, 99)
  assert.equal(snap2.items[0].tax_total, 9)
  assert.equal(snap2.tax_total, 9)
  assert.equal(snap2.discount_total, 11)
  assert.equal(snap2.total, 99)

  // Case 3 (P0-3b): Price 100, tax 10%, tax-inclusive discount 11 -> total 99, tax 9, discount_total 11
  await pool.query(`
    INSERT INTO public."order"(id, display_id, version, status, currency_code) VALUES ('ord_t_inc', 250603, 1, 'pending', 'usd');
    INSERT INTO public.order_line_item(id, title, unit_price, is_tax_inclusive) VALUES ('li_t_inc', 'Item IncDisc', 100, false);
    INSERT INTO public.order_item(id, order_id, item_id, quantity, unit_price, version) VALUES ('oi_t_inc', 'ord_t_inc', 'li_t_inc', 1, 100, 1);
    INSERT INTO public.order_line_item_tax_line(id, item_id, rate) VALUES ('tl_t_inc', 'li_t_inc', 10);
    INSERT INTO public.order_line_item_adjustment(id, item_id, amount, is_tax_inclusive, version) VALUES ('adj_t_inc', 'li_t_inc', 11, true, 1);
  `)
  const snap3 = (await loadLegacyInvoiceOrderSnapshotPg(pool, 'ord_t_inc'))!
  assert.equal(snap3.items[0].total, 99)
  assert.equal(snap3.items[0].tax_total, 9)
  assert.equal(snap3.tax_total, 9)
  assert.equal(snap3.discount_total, 11)
  assert.equal(snap3.total, 99)

  // Case 4 (P0-3c): Price 100, qty 2, return_received_quantity = 1, tax 10% -> total 110, tax 10
  await pool.query(`
    INSERT INTO public."order"(id, display_id, version, status, currency_code) VALUES ('ord_t_ret', 250604, 1, 'pending', 'usd');
    INSERT INTO public.order_line_item(id, title, unit_price, is_tax_inclusive) VALUES ('li_t_ret', 'Item Returned', 100, false);
    INSERT INTO public.order_item(id, order_id, item_id, quantity, return_received_quantity, unit_price, version)
      VALUES ('oi_t_ret', 'ord_t_ret', 'li_t_ret', 2, 1, 100, 1);
    INSERT INTO public.order_line_item_tax_line(id, item_id, rate) VALUES ('tl_t_ret', 'li_t_ret', 10);
  `)
  const snap4 = (await loadLegacyInvoiceOrderSnapshotPg(pool, 'ord_t_ret'))!
  assert.equal(snap4.items[0].total, 110)
  assert.equal(snap4.items[0].tax_total, 10)
  assert.equal(snap4.tax_total, 10)
  assert.equal(snap4.total, 110)

  // Case 5 (P0-4): Shipping 10, shipping discount 2 (v1 & v2; order is v2), shipping tax 10% -> shipping_total 8.80, tax_total 0.80, discount_total 2.20
  await pool.query(`
    INSERT INTO public."order"(id, display_id, version, status, currency_code) VALUES ('ord_t_ship', 250605, 2, 'pending', 'usd');
    INSERT INTO public.order_shipping_method(id, name, amount, is_tax_inclusive) VALUES ('sm_t_1', 'Express', 10, false);
    INSERT INTO public.order_shipping(id, order_id, shipping_method_id, version) VALUES ('osh_t_1', 'ord_t_ship', 'sm_t_1', 2);
    INSERT INTO public.order_shipping_method_tax_line(id, shipping_method_id, rate) VALUES ('smtl_t_1', 'sm_t_1', 10);
    INSERT INTO public.order_shipping_method_adjustment(id, shipping_method_id, amount, is_tax_inclusive, version) VALUES
      ('smadj_v1', 'sm_t_1', 5, false, 1),
      ('smadj_v2', 'sm_t_1', 2, false, 2);
  `)
  const snap5 = (await loadLegacyInvoiceOrderSnapshotPg(pool, 'ord_t_ship'))!
  assert.equal(snap5.shipping_total, 8.8)
  assert.equal(snap5.tax_total, 0.8)
  assert.equal(snap5.discount_total, 2.2)
  assert.equal(snap5.total, 8.8)
  assert.equal(snap5.shipping_methods[0].tax_lines.length, 1)
  assert.equal(snap5.shipping_methods[0].adjustments.length, 1)
})
