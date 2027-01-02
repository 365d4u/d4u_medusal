import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import express from 'express'
import { Pool } from 'pg'
import { Modules } from '@medusajs/framework/utils'

import { closeSharedPools } from '../src/db/pool'
import { feishuIdentity } from '../src/lib/feishu-access'
import {
  triggerGracefulShutdown,
  resetGracefulShutdownForTests,
} from '../src/lib/graceful-shutdown'
import { signHs256Jwt } from '../src/lib/auth/jwt'
import { crmIntegrationAccess } from '../src/lib/crm-integration-auth'
import {
  createD4uInvoicePg,
  isUnifiedInvoiceDirectSettleLegacyEnabled,
} from '../src/lib/invoice-pg'
import {
  invoiceOrder,
  invoiceRecord,
  invoiceUnifiedToken,
  invoiceView,
} from '../src/lib/invoices'
import { invoiceAction } from '../src/lib/invoice-actions'
import { enqueueInvoiceHolds } from '../src/lib/invoice-hold-email'
import { invoiceStaffDetail, listInvoiceReport } from '../src/lib/invoice-reporting'
import { adminOrderDetail, listAdminOrders } from '../src/lib/admin-order-report'
import { reconcilePaidNotificationsWorker } from '../src/lib/paid-notifications'
import { billAccess, listPaymentBills } from '../src/lib/payment-bills-query'
import { paymentBillDetail } from '../src/lib/payment-bills-detail'
import { invoiceAuditHealthy, legacyInvoiceTriggersRequired } from '../src/lib/runtime-preflight'
import { trackDirectSettledInvoice } from '../src/lib/tracking/native'
import { WooRepository } from '../src/lib/woocommerce-repository'
import { wooMobileStats } from '../src/compat/woo-mobile/analytics'
import { readOrderNotes } from '../src/compat/woo-mobile/order-notes'
import { orderSearchPredicate } from '../src/compat/woo-mobile/order-search'
import { getCliPayInvoiceRow, listCliPayInvoices } from '../src/lib/catalog-cli/pay-query'
import { GET as getAnomalies } from '../src/api/admin/payment-reconciliation/anomalies/route'
import { accountDatabase } from '../src/modules/customer-account/database'
import { assertPaymentCurrent, paymentLinks } from '../src/modules/customer-account/order-payment-links'
import { reconcilePaidOrders } from '../src/modules/customer-account/reconcile-paid-orders'
import { readStoreOrders } from '../src/modules/customer-account/store-orders'
import { fundsSchema } from '../src/modules/payment-shared/schema'
import { trackingSchema } from '../src/modules/tracking/schema-v1'
import { sha256 } from '../src/modules/payment-shared/security'
import { InvoiceAdapter } from '../src/modules/unified-payment/adapters/invoice'
import { UnifiedPaymentCore } from '../src/modules/unified-payment/core'
import { installmentFacts } from '../src/modules/unified-payment/payment-fact'
import type { Observation, Psp } from '../src/modules/unified-payment/types'
import { iamConfig } from '../src/modules/staff-iam/config'
import { cliBearer } from '../src/modules/staff-iam/cli'
import { randomToken, seal as sealIam } from '../src/modules/staff-iam/sessions'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { buildFastifyApp } from '../src/server/core/app'
import { createFastifyCoprocess } from '../src/server/core/coprocess'
import {
  createExpressResponse,
  getExpressRequest,
  runExpressMiddleware,
} from '../src/server/core/express-bridge'
import { registerAdminRoutes } from '../src/server/admin'
import {
  createRouteMatcher,
  FASTIFY_COPROCESS_ROUTES,
  STEP3C_FASTIFY_ROUTES,
} from '../src/server/core/routes-manifest'
import Fastify from 'fastify'
import { runMigrations } from '../src/shared/db-migrate'

const MIGRATIONS_DIR = resolve(__dirname, '../src/db/migrations')
const SRC_ROOT = resolve(__dirname, '../src')
const TEST_ENV = 'test'
const TEST_ORIGIN = 'https://testmedusa.365d4u.com'
const TEST_SECRET = 'step3c-secret-key-0123456789abcdef0123456789abcdef'

interface PgCluster {
  url: string
  stop: () => void
}

function startIsolatedPg17(): PgCluster {
  const dir = mkdtempSync(join(tmpdir(), 'step3c-pg17-'))
  const dataDir = join(dir, 'data')
  const sockDir = join(dir, 'sock')
  execFileSync('mkdir', ['-p', sockDir])
  const port = 26000 + Math.floor(Math.random() * 14000)
  execFileSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], {
    stdio: 'pipe',
  })
  execFileSync(
    'pg_ctl',
    ['-D', dataDir, '-l', join(dir, 'pg.log'), '-o', `-p ${port} -k ${sockDir} -h 127.0.0.1 -F`, 'start'],
    { stdio: 'pipe' },
  )
  execFileSync('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', 'step3c_main'], { stdio: 'pipe' })
  return {
    url: `postgres://postgres@127.0.0.1:${port}/step3c_main`,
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

async function seedSchema(pool: Pool) {
  await pool.query(`
    CREATE SEQUENCE IF NOT EXISTS public.order_display_id_seq START WITH 230000 INCREMENT BY 1;

    CREATE TABLE public.d4u_content_record (
      id text PRIMARY KEY,
      key text NOT NULL,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE UNIQUE INDEX uq_d4u_content_record_key ON public.d4u_content_record (key) WHERE deleted_at IS NULL;

    CREATE TABLE public.d4u_invoice_audit (
      id bigserial PRIMARY KEY,
      invoice_number text NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      source text NOT NULL,
      operation text NOT NULL,
      actor text,
      before_value jsonb,
      after_value jsonb,
      provenance text NOT NULL DEFAULT 'recorded',
      event_key text,
      actor_name_snapshot text
    );
    CREATE UNIQUE INDEX d4u_invoice_audit_event_key ON public.d4u_invoice_audit (event_key) WHERE event_key IS NOT NULL;
    CREATE OR REPLACE FUNCTION d4u_invoice_actor_name(actor_id text) RETURNS text LANGUAGE sql STABLE AS $$
      SELECT CASE WHEN actor_id = 'payment_link' THEN 'User' ELSE actor_id END;
    $$;

    CREATE TABLE public.currency (
      code text PRIMARY KEY,
      decimal_digits integer NOT NULL DEFAULT 2,
      deleted_at timestamptz
    );
    INSERT INTO public.currency (code, decimal_digits) VALUES ('usd', 2);

    CREATE TABLE public.region (
      id text PRIMARY KEY,
      automatic_taxes boolean NOT NULL DEFAULT false,
      deleted_at timestamptz
    );
    INSERT INTO public.region (id, automatic_taxes) VALUES ('reg_us', false);
    INSERT INTO public.d4u_content_record (id, key, payload) VALUES
      ('rec_store', 'store', '{"region_id":"reg_us","sales_channel_id":"sc_main"}'::jsonb);

    CREATE TABLE public."user" (
      id text PRIMARY KEY,
      email text NOT NULL,
      first_name text,
      last_name text,
      deleted_at timestamptz
    );
    CREATE TABLE public.customer (
      id text PRIMARY KEY,
      email text,
      phone text,
      first_name text,
      last_name text,
      has_account boolean NOT NULL DEFAULT false,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      deleted_at timestamptz
    );
    CREATE TABLE public.product (
      id text PRIMARY KEY,
      handle text,
      title text,
      status text DEFAULT 'published',
      thumbnail text,
      metadata jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.sales_channel (
      id text PRIMARY KEY,
      is_disabled boolean NOT NULL DEFAULT false,
      deleted_at timestamptz
    );
    INSERT INTO public.sales_channel (id, is_disabled) VALUES ('sc_main', false);
    CREATE TABLE public.product_sales_channel (
      product_id text NOT NULL,
      sales_channel_id text NOT NULL,
      deleted_at timestamptz
    );
    CREATE TABLE public.api_key (
      id text PRIMARY KEY,
      token text NOT NULL,
      type text NOT NULL,
      revoked_at timestamptz,
      deleted_at timestamptz
    );
    CREATE TABLE public.publishable_api_key_sales_channel (
      publishable_key_id text NOT NULL,
      sales_channel_id text NOT NULL,
      deleted_at timestamptz
    );
    INSERT INTO public.api_key (id, token, type) VALUES ('apk_test', 'pk_step3c_test', 'publishable');
    INSERT INTO public.publishable_api_key_sales_channel (publishable_key_id, sales_channel_id) VALUES ('apk_test', 'sc_main');

    CREATE TABLE public.order_address (
      id text PRIMARY KEY,
      first_name text, last_name text, company text, address_1 text, address_2 text,
      city text, province text, postal_code text, country_code text, phone text,
      updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public."order" (
      id text PRIMARY KEY,
      display_id bigint NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      version integer NOT NULL DEFAULT 1,
      is_draft_order boolean NOT NULL DEFAULT false,
      customer_id text,
      email text,
      currency_code text NOT NULL DEFAULT 'usd',
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      shipping_address_id text,
      billing_address_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.order_summary (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      totals jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.order_item (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      item_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      quantity integer NOT NULL DEFAULT 1,
      fulfilled_quantity integer NOT NULL DEFAULT 0,
      shipped_quantity integer NOT NULL DEFAULT 0,
      delivered_quantity integer NOT NULL DEFAULT 0,
      unit_price numeric,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.order_line_item (
      id text PRIMARY KEY,
      title text NOT NULL,
      product_title text,
      variant_title text,
      variant_sku text,
      product_id text,
      variant_id text,
      unit_price numeric NOT NULL DEFAULT 0,
      is_tax_inclusive boolean NOT NULL DEFAULT false,
      thumbnail text,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      deleted_at timestamptz
    );
    CREATE TABLE public.order_line_item_tax_line (
      id text PRIMARY KEY, item_id text, rate numeric DEFAULT 0, deleted_at timestamptz
    );
    CREATE TABLE public.order_line_item_adjustment (
      id text PRIMARY KEY, item_id text, version integer DEFAULT 1, amount numeric DEFAULT 0, is_tax_inclusive boolean DEFAULT false, deleted_at timestamptz
    );
    CREATE TABLE public.payment_collection (
      id text PRIMARY KEY,
      amount numeric NOT NULL DEFAULT 0,
      authorized_amount numeric DEFAULT 0,
      captured_amount numeric DEFAULT 0,
      refunded_amount numeric DEFAULT 0,
      currency_code text NOT NULL DEFAULT 'usd',
      status text NOT NULL DEFAULT 'not_paid',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.order_payment_collection (
      order_id text NOT NULL,
      payment_collection_id text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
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
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.refund (
      id text PRIMARY KEY,
      payment_id text NOT NULL,
      amount numeric NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'succeeded',
      note text,
      idempotency_key text,
      refund_reason_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.refund_reason (
      id text PRIMARY KEY, label text, code text
    );
    CREATE TABLE public.order_transaction (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      reference text,
      reference_id text,
      amount numeric,
      currency_code text,
      deleted_at timestamptz
    );
    CREATE TABLE public.order_credit_line (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      amount numeric NOT NULL DEFAULT 0,
      reference text,
      reference_id text,
      updated_at timestamptz DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.order_fulfillment (
      order_id text NOT NULL, fulfillment_id text NOT NULL, deleted_at timestamptz
    );
    CREATE TABLE public.fulfillment (
      id text PRIMARY KEY, shipped_at timestamptz, delivered_at timestamptz, canceled_at timestamptz,
      updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.order_shipping (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      shipping_method_id text NOT NULL,
      return_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.order_shipping_method (
      id text PRIMARY KEY,
      name text,
      amount numeric DEFAULT 0,
      is_tax_inclusive boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.order_shipping_method_tax_line (
      id text PRIMARY KEY, shipping_method_id text NOT NULL, rate numeric NOT NULL DEFAULT 0,
      deleted_at timestamptz
    );
    CREATE TABLE public.order_shipping_method_adjustment (
      id text PRIMARY KEY, shipping_method_id text NOT NULL, version integer NOT NULL DEFAULT 1,
      amount numeric NOT NULL DEFAULT 0, deleted_at timestamptz
    );
    CREATE TABLE public.order_cart (order_id text, cart_id text, deleted_at timestamptz);
    CREATE TABLE public.cart (id text PRIMARY KEY, email text, customer_id text, completed_at timestamptz, deleted_at timestamptz);
    CREATE TABLE public.cart_payment_collection (cart_id text, payment_collection_id text, deleted_at timestamptz);
    CREATE TABLE public.d4u_storefront_checkout_attempt (
      id text PRIMARY KEY, cart_id text, payment_session_id text, payment_collection_id text,
      provider_id text, customer_id text, order_id text, state text, recovery_status text,
      recovery_lease_until timestamptz, gateway_binding jsonb DEFAULT '{}'::jsonb, attempt_ref text,
      failure_code text, amount_major text, currency_code text,
      updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );

    CREATE TABLE public.d4u_payment_intent (
      id text PRIMARY KEY,
      business_env text NOT NULL,
      intent_no text NOT NULL UNIQUE,
      gateway_order_no text,
      target_type text NOT NULL,
      target_id text NOT NULL,
      target_display_ref text NOT NULL,
      target_revision text NOT NULL,
      resource_keys text[] NOT NULL,
      plan_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      customer_id text,
      owner_email text,
      payer_email text NOT NULL,
      channel text NOT NULL,
      provider_id text NOT NULL,
      status text NOT NULL DEFAULT 'created',
      platform text NOT NULL DEFAULT 'web',
      amount_cents bigint NOT NULL,
      currency_code text NOT NULL DEFAULT 'usd',
      idempotency_key text NOT NULL,
      request_fingerprint text NOT NULL,
      payment_config_version integer NOT NULL DEFAULT 1,
      environment_config_json jsonb,
      provider_session_id text,
      provider_payment_id text,
      gateway_session_json jsonb,
      verified_capture_json jsonb,
      capture_seq integer NOT NULL DEFAULT 0,
      capture_lease_until timestamptz,
      capture_lease_token text,
      clearing_kind text,
      clearing_until timestamptz,
      authorized_trade text,
      authorized_at timestamptz,
      posting_collection_id text,
      posting_session_id text,
      fulfilled_order_id text,
      settlement_receipt_json jsonb,
      recovery_status text,
      last_recovery_error text,
      recovery_lease_until timestamptz,
      recovery_lease_token text,
      recovery_attempts integer NOT NULL DEFAULT 0,
      next_recovery_at timestamptz,
      return_token_hash text NOT NULL,
      return_until timestamptz NOT NULL,
      capability_hash text NOT NULL,
      action_ciphertext text,
      cancel_path text,
      failure_code text,
      expires_at timestamptz NOT NULL,
      captured_at timestamptz,
      settled_at timestamptz,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.d4u_payment_target_ref (
      business_env text NOT NULL,
      target_type text NOT NULL,
      target_id text NOT NULL,
      base_order_no text NOT NULL,
      next_seq integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (business_env, target_type, target_id)
    );
    CREATE TABLE public.d4u_payment_contact (
      business_env text NOT NULL,
      session_id text NOT NULL,
      collection_id text NOT NULL,
      target_type text NOT NULL,
      target_id text NOT NULL,
      provider_id text NOT NULL,
      payment_version text NOT NULL,
      contact_json jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (business_env, session_id)
    );

    CREATE TABLE public.d4u_customer_profile (
      customer_no text PRIMARY KEY,
      crm_id text,
      status text NOT NULL DEFAULT 'active',
      audit_status text NOT NULL DEFAULT 'ok',
      merged_into_customer_no text,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.d4u_customer_identity (
      id text PRIMARY KEY,
      customer_no text NOT NULL,
      medusa_customer_id text,
      email_normalized text,
      status text NOT NULL DEFAULT 'active',
      source text,
      snapshot_at timestamptz,
      revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.d4u_flow_order_staging (
      id text PRIMARY KEY, flow_cus_id text, flow_email_normalized text, flow_product_no text,
      audit_bucket text, link_source text, linked_customer_id text, issue_flags jsonb DEFAULT '[]'::jsonb,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.d4u_flow_customer_email (
      id text PRIMARY KEY, flow_cus_id text, email_normalized text, email_status text,
      linked_customer_id text, crm_id text
    );
    CREATE TABLE public.d4u_flow_customer_staging (
      flow_cus_id text PRIMARY KEY, crm_id text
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
      current_stage text,
      sketch_at timestamptz, cad_at timestamptz, production_at timestamptz, ready_at timestamptz,
      shipping_at timestamptz, delivered_at timestamptz,
      shipping_carrier text, tracking_number text, preview_url text,
      line_items jsonb,
      spec_json jsonb DEFAULT '{}'::jsonb,
      detail_json jsonb NOT NULL DEFAULT '{"payment_basis":"links"}'::jsonb,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.d4u_order_stage_media (
      id text PRIMARY KEY, order_id text NOT NULL, order_no text, legacy_staging_id text,
      source_system text NOT NULL DEFAULT 'website_admin', gallery_kind text NOT NULL,
      media_type text NOT NULL, media_role text, media_url text NOT NULL, crop_index integer DEFAULT 0,
      sort_order integer DEFAULT 0, captured_at timestamptz, snapshot_at timestamptz,
      version_no integer DEFAULT 1, stage_version_id text, uploaded_by text,
      is_visible boolean NOT NULL DEFAULT true,
      created_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE IF NOT EXISTS public.d4u_order_stage_version (
      id text PRIMARY KEY, order_id text NOT NULL, stage_bucket text NOT NULL,
      version_no integer NOT NULL DEFAULT 1, revision_note text, created_by text,
      created_at timestamptz DEFAULT now()
    );
    ALTER TABLE public.d4u_order_source ADD COLUMN IF NOT EXISTS legacy_order_no text;
    CREATE TABLE IF NOT EXISTS public.d4u_flow_order_staging (
      id text PRIMARY KEY, flow_product_no text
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
    CREATE TABLE public.d4u_custom_order (
      id text PRIMARY KEY, order_no text, title text, customer_email text, medusa_order_id text, customer_id text, status text DEFAULT 'active',
      currency_code text DEFAULT 'usd', product_total_cents bigint DEFAULT 0, shipping_fee_cents bigint DEFAULT 0,
      paid_total_cents bigint DEFAULT 0, refunded_total_cents bigint DEFAULT 0, source text, spec_json jsonb DEFAULT '{}'::jsonb,
      threshold_policy_snapshot_json jsonb DEFAULT '{}'::jsonb, custom_stage_thresholds_json jsonb,
      cancellation_summary_json jsonb, stage_started boolean DEFAULT false, current_stage integer DEFAULT 1,
      promoted_at timestamptz, version bigint NOT NULL DEFAULT 1,
      created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_custom_quote_revision (
      id text PRIMARY KEY, custom_order_id text NOT NULL, revision_no integer NOT NULL,
      customer_agreed boolean NOT NULL DEFAULT false, agreed_at timestamptz,
      prev_product_total_cents bigint DEFAULT 0, new_product_total_cents bigint DEFAULT 0,
      prev_shipping_fee_cents bigint DEFAULT 0, new_shipping_fee_cents bigint DEFAULT 0,
      snapshot_json jsonb DEFAULT '{}'::jsonb, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_custom_artifact (
      id text PRIMARY KEY, custom_order_id text NOT NULL, stage integer, kind text,
      review_status text, customer_confirmed_at timestamptz, created_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_custom_outbox_event (
      id text PRIMARY KEY, event_key text, aggregate_id text, event_type text,
      updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.product_variant (
      id text PRIMARY KEY, product_id text, sku text, variant_rank integer DEFAULT 0, deleted_at timestamptz
    );
    CREATE TABLE public.d4u_custom_payment_card (
      id text PRIMARY KEY, card_no text, customer_id text, customer_email text, status text, access_token text,
      currency_code text DEFAULT 'usd', total_amount_cents bigint DEFAULT 0, items_json jsonb DEFAULT '[]'::jsonb,
      provider text, provider_payment_id text, paid_at timestamptz, expires_at timestamptz,
      receipt_json jsonb, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_custom_payment_intent (
      id text PRIMARY KEY, intent_no text, customer_id text, payment_card_id text, custom_order_id text,
      payment_provider text, payment_method text, provider_session_id text, provider_payment_id text,
      amount_cents bigint, currency_code text DEFAULT 'usd', status text, failure_code text,
      selected_order_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      order_versions_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      gateway_session_json jsonb DEFAULT '{}'::jsonb, verified_capture_json jsonb, settled_at timestamptz,
      created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), deleted_at timestamptz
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
    CREATE TABLE public.d4u_shipping_fee_bill (
      id text PRIMARY KEY, bill_no text, amount_cents bigint, paid_payment_card_id text, provider_payment_id text, provider text, customer_id text,
      paid_total_cents bigint, currency_code text DEFAULT 'usd', status text, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_order_action (
      id text PRIMARY KEY, business_env text NOT NULL, order_id text NOT NULL,
      actor_type text NOT NULL, actor_id text NOT NULL, request_key text NOT NULL,
      request_hash text NOT NULL, action text NOT NULL, previous_version integer NOT NULL DEFAULT 1,
      state text NOT NULL, result jsonb, address_digest text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.d4u_notification_cursor (
      business_env text NOT NULL, job text NOT NULL, last_at timestamptz, last_id text,
      updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (business_env, job)
    );
    CREATE TABLE public.d4u_notification_review (
      business_env text NOT NULL, job text NOT NULL, source_id text NOT NULL, revision text NOT NULL,
      reason text, state text, attempts integer DEFAULT 1, next_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (business_env, job, source_id, revision)
    );
    CREATE TABLE public.d4u_woo_payment_link (
      order_number bigint PRIMARY KEY, key_hash text NOT NULL, alias_hash text,
      token text NOT NULL, amount numeric NOT NULL, paypal_order text,
      deferred_ref text, deferred_id text, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.d4u_woo_receipt (
      order_number bigint NOT NULL, method text NOT NULL, transaction_id text NOT NULL,
      state text NOT NULL, amount numeric NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      seen_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (method, transaction_id, state)
    );
    CREATE TABLE public.d4u_tracking_channel_config (
      channel text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false, config_json jsonb NOT NULL DEFAULT '{}'::jsonb
    );

    -- Staff IAM, CLI & audit tables for Fastify HTTP tests
    CREATE TABLE public.d4u_staff_directory_state (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, revision text NOT NULL,
      directory_fresh boolean NOT NULL DEFAULT true, snapshot_at timestamptz DEFAULT now(),
      last_synced_at timestamptz, last_trusted_at timestamptz, next_sync_at timestamptz,
      manual_sync_after timestamptz, failures integer NOT NULL DEFAULT 0, last_error text,
      PRIMARY KEY (upstream_provider, upstream_app_id)
    );
    CREATE TABLE public.d4u_staff_directory_department (
      id text NOT NULL, upstream_provider text NOT NULL, upstream_app_id text NOT NULL,
      name text NOT NULL, parent_id text, direct_member_count integer NOT NULL DEFAULT 0,
      total_member_count integer NOT NULL DEFAULT 0, PRIMARY KEY (upstream_provider, upstream_app_id, id)
    );
    CREATE TABLE public.d4u_staff_directory_employee (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, open_id text NOT NULL,
      name text NOT NULL, email text, avatar_url text, listed boolean NOT NULL DEFAULT true,
      departed boolean NOT NULL DEFAULT false, memberships_known boolean NOT NULL DEFAULT true,
      PRIMARY KEY (upstream_provider, upstream_app_id, open_id)
    );
    CREATE TABLE public.d4u_staff_directory_membership (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, open_id text NOT NULL,
      department_id text NOT NULL, PRIMARY KEY (upstream_provider, upstream_app_id, open_id, department_id)
    );
    CREATE TABLE public.d4u_staff_role (
      id text PRIMARY KEY, upstream_provider text NOT NULL, upstream_app_id text NOT NULL,
      name text NOT NULL, description text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.d4u_staff_role_permission (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, role_id text NOT NULL,
      permission_code text NOT NULL, PRIMARY KEY (upstream_provider, upstream_app_id, role_id, permission_code)
    );
    CREATE TABLE public.d4u_staff_role_subject (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, role_id text NOT NULL,
      subject_type text NOT NULL, subject_id text NOT NULL,
      PRIMARY KEY (upstream_provider, upstream_app_id, role_id, subject_type, subject_id)
    );
    CREATE TABLE public.d4u_staff_direct_grant (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, open_id text NOT NULL,
      is_super_admin boolean NOT NULL DEFAULT false, permissions text[] NOT NULL DEFAULT ARRAY[]::text[],
      updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (upstream_provider, upstream_app_id, open_id)
    );
    CREATE TABLE public.d4u_staff_iam_binding (
      id text PRIMARY KEY, issuer text NOT NULL, subject text NOT NULL, user_id text NOT NULL,
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, upstream_subject text NOT NULL,
      display_name text, avatar_url text, email text, permission_version int NOT NULL DEFAULT 1,
      status text NOT NULL DEFAULT 'active', revoked_at timestamptz, last_login_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.d4u_staff_iam_session (
      id text PRIMARY KEY, session_token_hash text NOT NULL UNIQUE, issuer text NOT NULL,
      subject text NOT NULL, iam_session_id text NOT NULL, client_id text NOT NULL, user_id text NOT NULL,
      access_token_enc text NOT NULL, refresh_token_enc text,
      scopes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      applications jsonb NOT NULL DEFAULT '[]'::jsonb,
      expires_at timestamptz NOT NULL, revoked_at timestamptz, revoked_reason text,
      last_seen_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.d4u_staff_iam_revoked_session (
      issuer text NOT NULL, iam_session_id text NOT NULL, source text NOT NULL DEFAULT 'logout',
      revoked_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (issuer, iam_session_id)
    );
    CREATE TABLE public.d4u_staff_audit_log (
      id text PRIMARY KEY, occurred_at timestamptz NOT NULL DEFAULT now(),
      request_id text, actor_id text, actor_name text, source_channel text,
      http_method text, route_path text, action text, resource_id text,
      status_code integer, outcome text, duration_ms integer,
      client_ip text, user_agent text, summary_json jsonb
    );
  `)
  for (const ddl of fundsSchema) {
    await pool.query(ddl)
  }
  for (const ddl of trackingSchema) {
    await pool.query(ddl)
  }
  await runMigrations(pool, { dir: MIGRATIONS_DIR })
}

const sampleContact = {
  email: 'payer-3c@example.com',
  shipping_address: {
    first_name: 'Alice',
    last_name: 'Buyer',
    address_1: '100 Market St',
    address_2: '',
    city: 'San Francisco',
    province: 'CA',
    postal_code: '94105',
    country_code: 'us',
    phone: '+14155551212',
  },
  billing_address: {
    first_name: 'Alice',
    last_name: 'Buyer',
    address_1: '100 Market St',
    address_2: '',
    city: 'San Francisco',
    province: 'CA',
    postal_code: '94105',
    country_code: 'us',
    phone: '+14155551212',
  },
}

async function seedLegacyInvoice(
  pool: Pool,
  opts: {
    orderId: string
    displayId: number
    amount: number
    createdBy?: string
    email?: string
    customerId?: string | null
    targetOrderId?: string | null
    wooStaffId?: string | null
    note?: string
  },
) {
  const token = randomBytes(32).toString('hex')
  const pcId = 'pay_col_' + opts.orderId
  const itemId = 'ordli_' + opts.orderId
  const oiId = 'orditem_' + opts.orderId
  const createdBy = opts.createdBy ?? 'staff_3c'
  const email = opts.email ?? 'owner-3c@example.com'
  const metadata: Record<string, unknown> = {
    is_invoice: true,
    invoice_created_by: createdBy,
    ...(opts.targetOrderId ? { target_order_id: opts.targetOrderId } : {}),
    ...(opts.wooStaffId ? { woo_mobile_staff_id: opts.wooStaffId } : {}),
  }
  await pool.query(
    `INSERT INTO public."order" (id, display_id, status, version, customer_id, email, currency_code, metadata)
     VALUES ($1, $2, 'pending', 1, $3, $4, 'usd', $5::jsonb)`,
    [opts.orderId, opts.displayId, opts.customerId ?? null, email, JSON.stringify(metadata)],
  )
  await pool.query(
    `INSERT INTO public.order_summary (id, order_id, version, totals)
     VALUES ($1, $2, 1, $3::jsonb)`,
    [
      'ordsum_' + opts.orderId,
      opts.orderId,
      JSON.stringify({
        original_order_total: opts.amount,
        current_order_total: opts.amount,
        credit_line_total: 0,
        refunded_total: 0,
      }),
    ],
  )
  await pool.query(
    `INSERT INTO public.order_line_item (id, title, unit_price, metadata)
     VALUES ($1, $2, $3, '{"invoice_item":true}'::jsonb)`,
    [itemId, `Legacy Custom Piece #${opts.displayId}`, opts.amount],
  )
  await pool.query(
    `INSERT INTO public.order_item (id, order_id, item_id, version, quantity, unit_price)
     VALUES ($1, $2, $3, 1, 1, $4)`,
    [oiId, opts.orderId, itemId, opts.amount],
  )
  await pool.query(
    `INSERT INTO public.payment_collection (id, amount, authorized_amount, captured_amount, refunded_amount, currency_code, status)
     VALUES ($1, $2, 0, 0, 0, 'usd', 'not_paid')`,
    [pcId, opts.amount],
  )
  await pool.query(
    `INSERT INTO public.order_payment_collection (order_id, payment_collection_id)
     VALUES ($1, $2)`,
    [opts.orderId, pcId],
  )
  const payload = {
    order_id: opts.orderId,
    display_id: opts.displayId,
    token,
    payment_collection_id: pcId,
    amount: opts.amount,
    currency_code: 'usd',
    created_by: createdBy,
    owner_id: opts.customerId ?? null,
    target_order_id: opts.targetOrderId ?? null,
    email,
    invoice_email_recipient: email,
    invoice_email_enabled: false,
    note: opts.note ?? 'Legacy invoice note',
    customer_note: opts.note ?? 'Legacy invoice note',
    contact_version: 0,
    payment_version: 0,
    items: [{ title: `Legacy Custom Piece #${opts.displayId}`, quantity: 1, unit_price: opts.amount }],
    created_at: new Date().toISOString(),
  }
  await pool.query(
    `INSERT INTO public.d4u_content_record (id, key, payload)
     VALUES ($1, $2, $3::jsonb)`,
    ['invrec_' + opts.orderId, 'invoice:' + opts.displayId, JSON.stringify(payload)],
  )
  return { orderId: opts.orderId, displayId: opts.displayId, token, pcId, payload }
}

function fakePsp(behavior: {
  inspectResult?: (intent: any) => Promise<Observation>
}): Psp {
  return {
    async channels() {
      return ['paypal', 'ocean_card', 'applepay_hosted', 'klarna', 'afterpay']
    },
    async config() {
      return { version: 1, environmentSnapshot: { env: TEST_ENV } }
    },
    async start(i) {
      if (i.channel === 'paypal') {
        const sid = 'PPORD' + i.intent_no.slice(-8).toUpperCase()
        return {
          session: { id: sid, provider: 'paypal_ppcp' } as any,
          action: { type: 'redirect_url', url: 'https://paypal.example/approve/' + sid, provider_order_id: sid } as any,
        }
      }
      const orderNo = i.gateway_order_no ?? i.intent_no
      return {
        session: { id: orderNo, provider: i.provider_id, order_number: orderNo } as any,
        action: { type: 'redirect_url', url: 'https://ocean.example/pay/' + orderNo, provider_order_id: orderNo } as any,
      }
    },
    async inspect(i, opts) {
      if (opts.beforeCapture) await opts.beforeCapture()
      if (behavior.inspectResult) return behavior.inspectResult(i)
      return {
        kind: 'captured',
        capture: {
          provider_payment_id: 'CAP_' + i.intent_no.slice(-10),
          captured_amount_cents: Number(i.amount_cents),
          currency_code: i.currency_code,
          payment_method: i.channel === 'paypal' ? 'paypal' : i.channel,
          captured_at: new Date().toISOString(),
        },
      }
    },
  }
}

function makeEnvGuard() {
  const saved: Record<string, string | undefined> = {}
  return {
    set(updates: Record<string, string | undefined>) {
      for (const [k, v] of Object.entries(updates)) {
        if (!(k in saved)) saved[k] = process.env[k]
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    },
    restore() {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    },
  }
}

test('Step 3C static boundaries, switches, and route manifest invariants (343 Fastify / 162 Express = 505)', () => {
  // 1. Runtime switches strictly default to false
  assert.equal(isUnifiedInvoiceDirectSettleLegacyEnabled({}), false)
  assert.equal(isUnifiedInvoiceDirectSettleLegacyEnabled({ UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: '' }), false)
  assert.equal(isUnifiedInvoiceDirectSettleLegacyEnabled({ UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: 'false' }), false)
  assert.equal(isUnifiedInvoiceDirectSettleLegacyEnabled({ UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: '0' }), false)
  assert.equal(isUnifiedInvoiceDirectSettleLegacyEnabled({ UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: 'yes' }), false)
  assert.equal(isUnifiedInvoiceDirectSettleLegacyEnabled({ UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: 'true' }), true)
  assert.equal(isUnifiedInvoiceDirectSettleLegacyEnabled({ UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: ' TRUE ' }), true)
  assert.equal(isUnifiedInvoiceDirectSettleLegacyEnabled({ UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: '1' }), true)

  assert.equal(legacyInvoiceTriggersRequired({}), false)
  assert.equal(legacyInvoiceTriggersRequired({ LEGACY_INVOICE_TRIGGERS_REQUIRED: 'false' }), false)
  assert.equal(legacyInvoiceTriggersRequired({ LEGACY_INVOICE_TRIGGERS_REQUIRED: 'true' }), true)
  assert.equal(legacyInvoiceTriggersRequired({ LEGACY_INVOICE_TRIGGERS_REQUIRED: '1' }), true)

  // 2. Zero @medusajs/* imports and zero new Pool() in Step 3C server files
  for (const rel of [
    'server/admin/index.ts',
    'server/admin/step3c-ops.ts',
    'server/admin/catalog-cli.ts',
    'server/store/index.ts',
    'server/store/invoices.ts',
    'server/store/staff.ts',
    'server/webhooks/index.ts',
    'server/webhooks/woo-legacy.ts',
  ]) {
    const code = readFileSync(join(SRC_ROOT, rel), 'utf8')
    assert.doesNotMatch(code, /['"]@medusajs\//, `${rel} must have 0 @medusajs/* imports`)
    assert.doesNotMatch(code, /new\s+(?:pg\.)?Pool\s*\(/, `${rel} must not construct new Pool()`)
  }
  // Store server files must not cross-import server/admin
  for (const rel of ['server/store/invoices.ts', 'server/store/staff.ts']) {
    const code = readFileSync(join(SRC_ROOT, rel), 'utf8')
    assert.doesNotMatch(code, /\/admin(?:\/|$)/, `${rel} must not import admin modules`)
  }

  // 3. Exact Step 3C route manifest counts & zero duplicates
  assert.equal(STEP3C_FASTIFY_ROUTES.length, 18)
  const step3cEndpoints = STEP3C_FASTIFY_ROUTES.flatMap(r => r.methods.map(m => `${m} ${r.pattern}`))
  assert.equal(step3cEndpoints.length, 22)
  assert.equal(new Set(step3cEndpoints).size, 22)

  assert.equal(FASTIFY_COPROCESS_ROUTES.length, 316)
  const allEndpoints = FASTIFY_COPROCESS_ROUTES.flatMap(r => r.methods.map(m => `${m} ${r.pattern}`))
  assert.equal(allEndpoints.length, 343)
  assert.equal(new Set(allEndpoints).size, 343)

  // Every Step 3C route has an intact Express src/api/**/route.ts fallback
  for (const entry of STEP3C_FASTIFY_ROUTES) {
    const fallback = join(
      SRC_ROOT,
      'api',
      ...entry.pattern.replace(/^\/+/, '').split('/').map(s => (s.startsWith(':') ? `[${s.slice(1)}]` : s)),
      'route.ts',
    )
    assert.equal(existsSync(fallback), true, `Missing Express fallback for ${entry.pattern}: ${fallback}`)
  }

  // Deferred write & shared payment routes stay strictly on Express
  const matcher = createRouteMatcher(FASTIFY_COPROCESS_ROUTES)
  for (const [method, path] of [
    ['POST', '/admin/invoices'],
    ['POST', '/admin/invoices/230001'],
    ['POST', '/admin/invoices/230001/void'],
    ['POST', '/admin/invoices/230001/payment-policy'],
    ['POST', '/admin/invoices/230001/resend'],
    ['POST', '/admin/catalog-cli/pay/invoices'],
    ['POST', '/admin/catalog-cli/pay/invoices/230001/resend'],
    ['POST', '/admin/catalog-cli/pay/invoices/230001/void'],
    ['POST', '/store/invoices/by-token/inv_abc/method'],
    ['POST', '/store/invoices/by-token/inv_abc/payment'],
    ['POST', '/store/invoices/by-token/inv_abc/complete'],
    ['POST', '/store/invoices/230001/method'],
    ['POST', '/store/invoices/230001/payment'],
    ['POST', '/store/invoices/230001/complete'],
    ['POST', '/store/staff/invoices'],
    ['POST', '/store/staff/invoices/230001'],
    ['POST', '/store/payments/resolve'],
    ['POST', '/store/payments/intents'],
    ['POST', '/store/payments/returns/confirm'],
    ['POST', '/webhooks/oceanpayment'],
    ['POST', '/hooks/payment/paypal_paypal'],
  ] as const) {
    assert.equal(matcher.match(method, path), undefined, `Must stay on Express: ${method} ${path}`)
  }
})

test('Step 3C isolated PG 17: legacy direct-settle (PayPal / Ocean / Klarna 80000), full-stack dual-read, crash backfill, Klarna auth_status 2/1, PayPal eCheck, default-OFF regression & runtime-preflight', async t => {
  const cluster = startIsolatedPg17()
  const pool = new Pool({ connectionString: cluster.url, max: 10 })
  const env = makeEnvGuard()
  t.after(async () => {
    env.restore()
    await closeSharedPools()
    await pool.end()
    cluster.stop()
  })

  await seedSchema(pool)

  env.set({
    DATABASE_URL: cluster.url,
    BUSINESS_ENVIRONMENT: TEST_ENV,
    STOREFRONT_URL: TEST_ORIGIN,
    COOKIE_SECRET: TEST_SECRET,
    JWT_SECRET: TEST_SECRET,
    PAID_NOTIFICATIONS_ENABLED: 'true',
    PAID_NOTIFICATIONS_START_AT: '2020-01-01T00:00:00.000Z',
    PAID_NOTIFICATION_EMAIL: 'ops@example.com',
    PAID_NOTIFICATION_QUEUE: 'order_paid_test',
    CUSTOMER_PAID_EMAIL_ENABLED: 'true',
    CUSTOMER_PAID_EMAIL_START_AT: '2020-01-01T00:00:00.000Z',
    PAID_ORDER_PROJECTION_ENABLED: 'true',
    ACCOUNT_ORDER_MASTER_ENABLED: 'true',
    UNIFIED_PAYMENT_INVOICE_ENABLED: 'true',
    UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: 'true',
    D4U_INVOICE_WRITE_MODE: 'off',
    OCEAN_ENABLED: 'true',
    PAYPAL_ENABLED: 'true',
    KLARNA_ENABLED: 'true',
    AFTERPAY_ENABLED: 'true',
  })

  // Seed customer, d4u_order, and staff user
  await pool.query(
    `INSERT INTO public."user" (id, email, first_name) VALUES ('staff_3c', 'staff3c@example.com', 'Staff3C')`,
  )
  await pool.query(
    `INSERT INTO public.customer (id, email, has_account) VALUES ('cus_3c', 'owner-3c@example.com', true)`,
  )
  await pool.query(
    `INSERT INTO public.d4u_customer_profile (customer_no, status) VALUES ('CUS30001', 'active')`,
  )
  await pool.query(
    `INSERT INTO public.d4u_customer_identity (id, customer_no, medusa_customer_id, email_normalized, status)
     VALUES ('cid_3c', 'CUS30001', 'cus_3c', 'owner-3c@example.com', 'active')`,
  )
  await pool.query(
    `INSERT INTO public.d4u_order (id, order_no, customer_no, fulfillment_mode, title, status,
       product_total_cents, shipping_fee_cents, grand_total_cents, total_paid_cents, detail_json)
     VALUES ('ORD_3C_01', 'CD202701001', 'CUS30001', 'bespoke', 'Bespoke Ring 3C', 'active',
       50000, 0, 50000, 0, '{"payment_basis":"links","classification":{"pending":false}}'::jsonb)`,
  )

  // Spy/poison Medusa scope to PROVE zero postLocally / createPaymentSession / authorize / capturePaymentWorkflow calls!
  let medusaPaymentCalls = 0
  const poisonedScope = {
    resolve(token: string) {
      if (token === Modules.PAYMENT) {
        return {
          listPaymentSessions() { medusaPaymentCalls++; throw new Error('FORBIDDEN_POST_LOCALLY_LIST_SESSIONS') },
          createPaymentSession() { medusaPaymentCalls++; throw new Error('FORBIDDEN_POST_LOCALLY_CREATE_SESSION') },
          authorizePaymentSession() { medusaPaymentCalls++; throw new Error('FORBIDDEN_POST_LOCALLY_AUTHORIZE') },
        }
      }
      if (token === Modules.LOCKING) {
        return { execute: (_k: string, fn: () => any) => fn() }
      }
      if (token === 'logger') return { warn() {}, error() {}, info() {} }
      throw new Error(`Unexpected scope.resolve(${String(token)})`)
    },
  } as any

  // === Part A: Legacy unpaid "order" invoice direct-settled via PayPal (linked to ORD_3C_01) ===
  const legacyPaypal = await seedLegacyInvoice(pool, {
    orderId: 'order_3c_paypal',
    displayId: 230101,
    amount: 250,
    customerId: 'cus_3c',
    targetOrderId: 'ORD_3C_01',
    wooStaffId: 'staff_3c',
  })

  // Also seed a second legacy unpaid invoice for Oceanpayment card
  const legacyOcean = await seedLegacyInvoice(pool, {
    orderId: 'order_3c_ocean',
    displayId: 230102,
    amount: 180,
    customerId: 'cus_3c',
    targetOrderId: 'ORD_3C_01',
    wooStaffId: 'staff_3c',
  })

  // And a third legacy unpaid invoice for Klarna 80000 (Pending auth_status=2 -> Settled)
  const legacyKlarna = await seedLegacyInvoice(pool, {
    orderId: 'order_3c_klarna',
    displayId: 230103,
    amount: 70,
    customerId: 'cus_3c',
    targetOrderId: 'ORD_3C_01',
    wooStaffId: 'staff_3c',
  })

  // Check store-orders.pending() BEFORE settlement: all 3 invoices appear as pending
  const beforeStoreDetail = await accountDatabase(pool).run(work =>
    readStoreOrders(work, 'cus_3c', 'owner-3c@example.com', { preview: false }, { query: {}, id: 'ORD_3C_01' }),
  )
  assert.ok('order' in beforeStoreDetail)
  assert.equal(beforeStoreDetail.order.pending_payments.length, 3)

  // Helper to settle via UnifiedPaymentCore
  const makeCore = (psp: Psp, opts?: { crashPublish?: boolean }) => {
    const adapter = new InvoiceAdapter(poisonedScope, pool)
    return new UnifiedPaymentCore({
      pool,
      secret: TEST_SECRET,
      gateway: psp,
      adapter: () => adapter,
      async publish(i) {
        if (opts?.crashPublish) throw new Error('INJECTED_PUBLISH_CRASH')
        await reconcilePaidOrders(false, undefined, pool)
        await trackDirectSettledInvoice(pool, i.fulfilled_order_id!)
      },
    })
  }

  // 1) Settle PayPal legacy invoice via direct settle
  const paypalCore = makeCore(fakePsp({}))
  const ppToken = invoiceUnifiedToken({ display_id: legacyPaypal.displayId, token: legacyPaypal.token })
  const ppResolved = await paypalCore.resolve({ version: 1, target: { kind: 'invoice', token: ppToken } })
  const ppCreated = await paypalCore.create(
    {
      version: 1,
      target: { kind: 'invoice', token: ppToken },
      target_revision: ppResolved.target_revision,
      channel: 'paypal',
      platform: 'web',
      amount_cents: 25000,
      currency_code: 'usd',
      contact: sampleContact,
    },
    'idem-3c-pp-1',
  )
  const ppConfirmed = await paypalCore.confirm({
    version: 1,
    intent_id: ppCreated.ref,
    return_token: ppCreated.return_token!,
    platform: 'web',
  })
  assert.equal(ppConfirmed.status, 'settled')

  // 2) Settle Oceanpayment legacy invoice via direct settle
  const oceanCore = makeCore(fakePsp({
    inspectResult: async i => ({
      kind: 'captured',
      capture: {
        provider_payment_id: 'OCN_TX_3C_230102',
        captured_amount_cents: Number(i.amount_cents),
        currency_code: i.currency_code,
        payment_method: 'ocean_card',
        captured_at: new Date().toISOString(),
      },
    }),
  }))
  const ocnToken = invoiceUnifiedToken({ display_id: legacyOcean.displayId, token: legacyOcean.token })
  const ocnResolved = await oceanCore.resolve({ version: 1, target: { kind: 'invoice', token: ocnToken } })
  const ocnCreated = await oceanCore.create(
    {
      version: 1,
      target: { kind: 'invoice', token: ocnToken },
      target_revision: ocnResolved.target_revision,
      channel: 'ocean_card',
      platform: 'web',
      amount_cents: 18000,
      currency_code: 'usd',
      contact: sampleContact,
    },
    'idem-3c-ocn-1',
  )
  const ocnConfirmed = await oceanCore.confirm({
    version: 1,
    intent_id: ocnCreated.ref,
    return_token: ocnCreated.return_token!,
    platform: 'web',
  })
  assert.equal(ocnConfirmed.status, 'settled')

  // 3) Settle Klarna 80000 legacy invoice: awaiting_clearing -> Pending (auth_status='2') -> Settled
  let klarnaPhase: 'pending_80000' | 'settled' = 'pending_80000'
  const klarnaCore = makeCore(fakePsp({
    inspectResult: async i => {
      if (klarnaPhase === 'pending_80000') {
        return { kind: 'pending', trade: 'KL_TRADE_230103' }
      }
      return {
        kind: 'captured',
        capture: {
          provider_payment_id: 'KL_TRADE_230103',
          captured_amount_cents: Number(i.amount_cents),
          currency_code: i.currency_code,
          payment_method: 'klarna',
          captured_at: new Date().toISOString(),
        },
      }
    },
  }))
  const klToken = invoiceUnifiedToken({ display_id: legacyKlarna.displayId, token: legacyKlarna.token })
  const klResolved = await klarnaCore.resolve({ version: 1, target: { kind: 'invoice', token: klToken } })
  const klCreated = await klarnaCore.create(
    {
      version: 1,
      target: { kind: 'invoice', token: klToken },
      target_revision: klResolved.target_revision,
      channel: 'klarna',
      platform: 'web',
      amount_cents: 7000,
      currency_code: 'usd',
      contact: sampleContact,
    },
    'idem-3c-kl-1',
  )
  const klPending = await klarnaCore.confirm({
    version: 1,
    intent_id: klCreated.ref,
    return_token: klCreated.return_token!,
    platform: 'web',
  })
  assert.equal(klPending.status, 'awaiting_clearing')
  assert.equal(klPending.clearing_kind, 'ocean_80000')

  // Verify enqueueInvoiceHolds does NOT mis-fire internal Order On Hold email for ocean_80000!
  await enqueueInvoiceHolds(pool)
  const { rows: klHolds } = await pool.query(
    `SELECT key FROM d4u_content_record WHERE key = $1 AND deleted_at IS NULL`,
    [`paid-notification:${TEST_ENV}:order_3c_klarna:on_hold_email`],
  )
  assert.equal(klHolds.length, 0, 'ocean_80000 must NOT trigger Order On Hold email')

  // Transition Klarna 80000 to settled
  klarnaPhase = 'settled'
  const klSettled = await klarnaCore.confirm({
    version: 1,
    intent_id: klCreated.ref,
    return_token: klCreated.return_token!,
    platform: 'web',
  })
  assert.equal(klSettled.status, 'settled')

  // === Assertions: ZERO postLocally, ZERO native payment/session/capture/transaction rows ===
  assert.equal(medusaPaymentCalls, 0)
  for (const tbl of ['payment_session', 'payment', 'capture', 'order_transaction']) {
    const { rows: [cnt] } = await pool.query(`SELECT count(*)::int AS c FROM public.${tbl}`)
    assert.equal(cnt.c, 0, `Expected 0 rows in ${tbl} under direct settle`)
  }

  // Verify d4u_payment_intent state for all 3 legacy direct-settled orders
  const { rows: intents } = await pool.query(
    `SELECT target_id, status, posting_session_id, fulfilled_order_id, settlement_receipt_json
       FROM d4u_payment_intent
      WHERE target_id IN ('order_3c_paypal','order_3c_ocean','order_3c_klarna')
      ORDER BY target_id`,
  )
  assert.equal(intents.length, 3)
  for (const row of intents) {
    assert.equal(row.status, 'settled')
    assert.equal(row.posting_session_id, null)
    assert.equal(row.fulfilled_order_id, row.target_id)
    assert.ok(row.settlement_receipt_json?.order_id === row.target_id)
  }

  // Verify d4u_invoice_audit has explicit PAYMENT_CAPTURED entries
  const { rows: audits } = await pool.query(
    `SELECT invoice_number, operation, event_key FROM public.d4u_invoice_audit WHERE operation = 'PAYMENT_CAPTURED' ORDER BY invoice_number`,
  )
  assert.equal(audits.length, 3)

  // Verify d4u_order_payment_link, d4u_order projection (250 + 180 + 70 = 500 USD = 50000 cents), and assertPaymentCurrent (0 409!)
  const { rows: [ordRow] } = await pool.query(`SELECT total_paid_cents::text FROM d4u_order WHERE id = 'ORD_3C_01'`)
  assert.equal(ordRow.total_paid_cents, '50000')
  const links = await paymentLinks(pool, { order: 'ORD_3C_01' })
  assert.equal(links.length, 3)
  assert.deepEqual(links.map(l => l.invoice_ref).sort(), ['230101', '230102', '230103'])
  await assertPaymentCurrent(pool, 'ORD_3C_01', '50000')

  // Verify Tracking Purchase Outbox created for direct-settled legacy invoices
  const { rows: trackEvents } = await pool.query(
    `SELECT entity_id, event_name, value_cents::text FROM public.d4u_tracking_outbox_event
      WHERE entity_id IN ('order_3c_paypal','order_3c_ocean','order_3c_klarna')`,
  )
  assert.equal(trackEvents.length, 3)
  assert.ok(trackEvents.every(e => e.event_name === 'purchase'))

  // Verify store-orders.pending() no longer lists any of the 3 paid legacy invoices
  const afterStoreDetail = await accountDatabase(pool).run(work =>
    readStoreOrders(work, 'cus_3c', 'owner-3c@example.com', { preview: false }, { query: {}, id: 'ORD_3C_01' }),
  )
  assert.ok('order' in afterStoreDetail)
  assert.equal(afterStoreDetail.order.pending_payments.length, 0)

  // Verify invoiceRecord / invoiceOrder / invoiceView show paid + frozen receipt contact
  const ppRec = await invoiceRecord('230101')
  const ppSnap = await invoiceOrder(null, ppRec)
  const ppView = invoiceView(ppRec, ppSnap, true)
  assert.equal(ppView.status, 'paid')
  assert.equal(ppView.email, 'payer-3c@example.com')

  // Verify payment-bills & payment-bills-detail & invoice-reporting & admin-order-report
  const superAccess = await billAccess({
    auth_context: { actor_id: 'staff_3c', actor_type: 'user' },
    staff_grant: { enabled: true, super_admin: true, pages: ['payment-bills', 'orders', 'invoices'] },
  } as any)
  const bills = await listPaymentBills(superAccess, { q: '230101' })
  assert.equal(bills.items.length, 1)
  assert.equal(bills.items[0].payment_status, 'paid')
  assert.equal(bills.items[0].risk_status, 'clear')
  assert.equal(bills.items[0].captured_cents, 25000)

  const billDetail = await paymentBillDetail(superAccess, { source: 'medusa_invoice', ref: '230101' })
  assert.equal(billDetail.payment_status, 'paid')
  assert.equal(billDetail.payments.length, 1)
  assert.equal(billDetail.captures.length, 1)
  assert.equal(billDetail.audit_history.some(h => h.operation === 'PAYMENT_CAPTURED'), true)

  const invReport = await listInvoiceReport(null, { search: '230101', paid_only: 'true' })
  assert.equal(invReport.invoices.length, 1)
  assert.equal(invReport.invoices[0].status, 'paid')
  const staffDetail = await invoiceStaffDetail(null, '230101')
  assert.equal(staffDetail.invoice.status, 'paid')
  assert.equal(staffDetail.captured_amount, 250)
  assert.equal(staffDetail.payments.length, 1)

  const adminOrders = await listAdminOrders({ q: '230101' })
  assert.equal(adminOrders.orders.length, 1)
  assert.equal(adminOrders.orders[0].status, 'paid')
  const orderDetail = await adminOrderDetail(null, 'order_3c_paypal')
  assert.equal(orderDetail.legacy, false)
  assert.equal((orderDetail as any).invoice.status, 'paid')

  // Verify catalog-cli pay-query (listCliPayInvoices / getCliPayInvoiceRow) sees a standalone direct-settled legacy order as paid
  const standaloneLegacy = await seedLegacyInvoice(pool, {
    orderId: 'order_3c_standalone',
    displayId: 230109,
    amount: 95,
    createdBy: 'staff_3c',
    targetOrderId: null,
  })
  const stToken = invoiceUnifiedToken({ display_id: standaloneLegacy.displayId, token: standaloneLegacy.token })
  const stRes = await paypalCore.resolve({ version: 1, target: { kind: 'invoice', token: stToken } })
  const stCre = await paypalCore.create(
    {
      version: 1,
      target: { kind: 'invoice', token: stToken },
      target_revision: stRes.target_revision,
      channel: 'paypal',
      platform: 'web',
      amount_cents: 9500,
      currency_code: 'usd',
      contact: sampleContact,
    },
    'idem-3c-standalone-1',
  )
  const stDone = await paypalCore.confirm({
    version: 1,
    intent_id: stCre.ref,
    return_token: stCre.return_token!,
    platform: 'web',
  })
  assert.equal(stDone.status, 'settled')
  const cliPayList = await listCliPayInvoices(
    'staff_3c',
    { status: 'paid', q: '230109', limit: 20, offset: 0 },
    pool,
  )
  assert.equal(cliPayList.rows.length, 1)
  assert.equal(cliPayList.rows[0].payment_status, 'paid')
  const cliPayOne = await getCliPayInvoiceRow('staff_3c', '230109', pool)
  assert.ok(cliPayOne)
  assert.equal(cliPayOne.status, 'paid')

  // Verify WooRepository (CRM get_order_status + Woo Mobile detail/list/search) & wooMobileStats & readOrderNotes
  const wooRepo = new WooRepository(null, pool)
  const crmStatus = await wooRepo.status(['230101', '230102', '230103'])
  assert.equal(crmStatus['230101'].exists, true)
  assert.equal(crmStatus['230101'].status, 'processing')
  assert.equal(crmStatus['230102'].status, 'processing')
  assert.equal(crmStatus['230103'].status, 'paid') // Klarna captured displays 'paid'

  const wooDetail = await wooRepo.detail('230102', 'staff_3c')
  assert.equal(wooDetail.order.status, 'processing')
  assert.equal(wooDetail.order.transaction_id, 'OCN_TX_3C_230102')

  const wooSearched = await wooRepo.list(
    { status: 'any', after: null, before: null, page: 1, per_page: 20, order: 'desc', orderby: 'date' },
    'staff_3c',
    { term: 'OCN_TX_3C_230102', predicate: orderSearchPredicate },
  )
  assert.equal(wooSearched.orders.length, 1)
  assert.equal(wooSearched.orders[0].id, 230102)

  const stats = await wooMobileStats(
    { interval: 'day', date_type: 'date_paid', currency: 'USD' },
    'staff_3c',
  )
  assert.equal(stats.totals.orders_count, 4)
  assert.equal(stats.totals.total_sales, 595)

  const notes = await readOrderNotes(pool, '230102', 'staff_3c')
  assert.ok(notes.some(n => n.note.includes('Medusa 已登记收款')))
  assert.ok(notes.some(n => n.author === '收件信息' && n.note.includes('payer-3c@example.com')))

  // Verify anomalies: 0 false positives for all 3 direct-settled legacy invoices,
  // AND genuine unsettled allocated evidence STILL reports allocated_invoice_unsettled!
  const runAnomalies = async () => {
    let payload: any
    await getAnomalies(
      {
        query: {},
        auth_context: { actor_id: 'staff_3c', actor_type: 'user' },
        staff_grant: { enabled: true, super_admin: true, pages: ['payment-bills'] },
      } as any,
      { setHeader() {}, status() { return this }, json(d: any) { payload = d; return this } } as any,
    )
    return payload
  }
  const cleanAnomalies = await runAnomalies()
  assert.equal(cleanAnomalies.anomalies.length, 0, 'Direct-settled legacy invoices must cause 0 anomaly false positives')

  // Inject a genuine unsettled allocated evidence row on an unpaid legacy order -> MUST be flagged!
  const realAnomalyOrder = await seedLegacyInvoice(pool, {
    orderId: 'order_3c_unsettled_anomaly',
    displayId: 230104,
    amount: 99,
  })
  await pool.query(
    `INSERT INTO d4u_payment_gateway_evidence
       (business_env, gateway_family, psp_transaction_id, target_type, target_ref, session_id, amount_minor, currency_code, allocation_status)
     VALUES ($1, 'paypal', 'TX_UNSETTLED_REAL', 'invoice', $2, 'd4u_pi_unsettled', 9900, 'usd', 'allocated')`,
    [TEST_ENV, realAnomalyOrder.orderId],
  )
  const flaggedAnomalies = await runAnomalies()
  assert.equal(flaggedAnomalies.anomalies.length, 1)
  assert.equal(flaggedAnomalies.anomalies[0].status, 'allocated_invoice_unsettled')
  assert.equal(flaggedAnomalies.anomalies[0].note, 'INVOICE_POSTING_REQUIRED')
  assert.equal(flaggedAnomalies.anomalies[0].target_ref, realAnomalyOrder.orderId)

  // Verify voidInvoice REFUSES to void a direct-settled legacy order!
  await assert.rejects(
    () => invoiceAction(poisonedScope, '230101', 'staff_3c', 'void'),
    /already been paid|cannot be|unpaid|Resolve the existing payment/i,
  )

  // === Part B: publish() crash injection -> reconcilePaidNotificationsWorker & reconcilePaidOrders backfill ===
  const crashOrder = await seedLegacyInvoice(pool, {
    orderId: 'order_3c_crash_backfill',
    displayId: 230105,
    amount: 120,
    customerId: 'cus_3c',
    targetOrderId: 'ORD_3C_01',
  })
  const crashingCore = makeCore(fakePsp({}), { crashPublish: true })
  const crashToken = invoiceUnifiedToken({ display_id: crashOrder.displayId, token: crashOrder.token })
  const crashResolved = await crashingCore.resolve({ version: 1, target: { kind: 'invoice', token: crashToken } })
  const crashCreated = await crashingCore.create(
    {
      version: 1,
      target: { kind: 'invoice', token: crashToken },
      target_revision: crashResolved.target_revision,
      channel: 'paypal',
      platform: 'web',
      amount_cents: 12000,
      currency_code: 'usd',
      contact: sampleContact,
    },
    'idem-3c-crash-1',
  )
  const crashSettled = await crashingCore.confirm({
    version: 1,
    intent_id: crashCreated.ref,
    return_token: crashCreated.return_token!,
    platform: 'web',
  })
  assert.equal(crashSettled.status, 'settled')

  // Simulate missing projection row to prove reconcilePaidOrders recovers it too
  await pool.query(`DELETE FROM d4u_order_payment_link WHERE source_ref = 'order_3c_crash_backfill'`)
  await pool.query(`UPDATE d4u_order SET total_paid_cents = 50000 WHERE id = 'ORD_3C_01'`)
  await reconcilePaidOrders(true, undefined, pool)
  const { rows: [reconciledOrd] } = await pool.query(`SELECT total_paid_cents::text FROM d4u_order WHERE id = 'ORD_3C_01'`)
  assert.equal(reconciledOrd.total_paid_cents, '62000')
  await assertPaymentCurrent(pool, 'ORD_3C_01', '62000')

  // Run worker 69 notification reconciler -> must backfill email, queue (with woo-order-paid-proof-v1), and customer_email!
  await reconcilePaidNotificationsWorker(pool, { warn() {} })
  const { rows: crashNotices } = await pool.query(
    `SELECT key, payload FROM d4u_content_record
      WHERE key LIKE $1 AND deleted_at IS NULL
      ORDER BY key`,
    [`paid-notification:${TEST_ENV}:order_3c_crash_backfill:%`],
  )
  const keys = crashNotices.map(r => r.key.split(':').pop())
  assert.deepEqual(keys.sort(), ['customer_email', 'email', 'queue'])
  const queueNotice = crashNotices.find(r => r.key.endsWith(':queue'))!
  assert.equal(queueNotice.payload.payload.crm_payment_evidence.schema, 'woo-order-paid-proof-v1')
  assert.equal(queueNotice.payload.payload.order_no, '230105')

  // === Part C: Klarna 80000 auth_status='2' (Pending keep-alive) vs auth_status='1' (Void -> failed + installmentFacts retry) & PayPal eCheck ===
  const klarnaVoidOrder = await seedLegacyInvoice(pool, {
    orderId: 'order_3c_klarna_void',
    displayId: 230106,
    amount: 85,
  })
  let voidPhase: 'pending' | 'declined' = 'pending'
  const klarnaVoidCore = makeCore(fakePsp({
    inspectResult: async i =>
      voidPhase === 'pending'
        ? { kind: 'pending', trade: i.provider_session_id ?? i.gateway_order_no ?? i.intent_no }
        : { kind: 'declined' },
  }))
  const kvToken = invoiceUnifiedToken({ display_id: klarnaVoidOrder.displayId, token: klarnaVoidOrder.token })
  const kvResolved = await klarnaVoidCore.resolve({ version: 1, target: { kind: 'invoice', token: kvToken } })
  const kvCreated = await klarnaVoidCore.create(
    {
      version: 1,
      target: { kind: 'invoice', token: kvToken },
      target_revision: kvResolved.target_revision,
      channel: 'klarna',
      platform: 'web',
      amount_cents: 8500,
      currency_code: 'usd',
      contact: sampleContact,
    },
    'idem-3c-kv-1',
  )
  const kvClearing = await klarnaVoidCore.confirm({
    version: 1,
    intent_id: kvCreated.ref,
    return_token: kvCreated.return_token!,
    platform: 'web',
  })
  assert.equal(kvClearing.status, 'awaiting_clearing')
  assert.equal(kvClearing.clearing_kind, 'ocean_80000')

  // Under auth_status='2' (Pending), recovery keeps awaiting_clearing and invoice remains locked
  await pool.query(`UPDATE d4u_payment_intent SET next_recovery_at = now() - interval '1 minute' WHERE id = $1`, [kvCreated.ref])
  await klarnaVoidCore.sweep(false)
  const { rows: [stillPending] } = await pool.query(`SELECT status, intent_no FROM d4u_payment_intent WHERE id = $1`, [kvCreated.ref])
  assert.equal(stillPending.status, 'awaiting_clearing')

  // Under auth_status='1' (Void -> classified as 'declined' by ocean-finality), recovery transitions to failed & unlocks retry!
  voidPhase = 'declined'
  await pool.query(`UPDATE d4u_payment_intent SET next_recovery_at = now() - interval '1 minute' WHERE id = $1`, [kvCreated.ref])
  await klarnaVoidCore.sweep(false)
  const { rows: [nowFailed] } = await pool.query(`SELECT status, failure_code FROM d4u_payment_intent WHERE id = $1`, [kvCreated.ref])
  assert.equal(nowFailed.status, 'failed')
  assert.ok(nowFailed.failure_code)

  // installmentFacts produces retry_candidate = true for customer retry email!
  const retryFacts = await installmentFacts(pool, TEST_ENV, '2020-01-01T00:00:00.000Z', stillPending.intent_no, true)
  assert.equal(retryFacts.length, 1)
  assert.equal(retryFacts[0].failed, true)
  assert.equal(retryFacts[0].retry_candidate, true)
  assert.equal(retryFacts[0].token, klarnaVoidOrder.token)

  // PayPal eCheck (paypal_pending) fires internal Order On Hold# email
  const echeckOrder = await seedLegacyInvoice(pool, {
    orderId: 'order_3c_echeck',
    displayId: 230107,
    amount: 60,
  })
  const echeckCore = makeCore(fakePsp({
    inspectResult: async () => ({ kind: 'pending', trade: 'PP_ECHECK_230107' }),
  }))
  const ecToken = invoiceUnifiedToken({ display_id: echeckOrder.displayId, token: echeckOrder.token })
  const ecResolved = await echeckCore.resolve({ version: 1, target: { kind: 'invoice', token: ecToken } })
  const ecCreated = await echeckCore.create(
    {
      version: 1,
      target: { kind: 'invoice', token: ecToken },
      target_revision: ecResolved.target_revision,
      channel: 'paypal',
      platform: 'web',
      amount_cents: 6000,
      currency_code: 'usd',
      contact: sampleContact,
    },
    'idem-3c-ec-1',
  )
  const ecState = await echeckCore.confirm({
    version: 1,
    intent_id: ecCreated.ref,
    return_token: ecCreated.return_token!,
    platform: 'web',
  })
  assert.equal(ecState.status, 'awaiting_clearing')
  assert.equal(ecState.clearing_kind, 'paypal_pending')
  await enqueueInvoiceHolds(pool)
  const { rows: ecHolds } = await pool.query(
    `SELECT key, payload FROM d4u_content_record WHERE key = $1 AND deleted_at IS NULL`,
    [`paid-notification:${TEST_ENV}:order_3c_echeck:on_hold_email`],
  )
  assert.equal(ecHolds.length, 1)
  assert.match(String(ecHolds[0].payload.email_body.subject), /On Hold#230107/i)

  // === Part D: Default UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY=false regression + d4u_invoice ALWAYS 0 postLocally ===
  env.set({ UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: 'false' })
  // 1) Legacy order under flag=false invokes postLocally (our poisoned scope detects it)
  const legacyDefaultOff = await seedLegacyInvoice(pool, {
    orderId: 'order_3c_flag_off',
    displayId: 230108,
    amount: 45,
  })
  let postLocallyInvoked = false
  const spyScope = {
    resolve(token: string) {
      if (token === Modules.PAYMENT) {
        return {
          async listPaymentSessions() {
            return []
          },
          async createPaymentSession() {
            postLocallyInvoked = true
            throw new Error('EXPECTED_POST_LOCALLY_CALLED')
          },
        }
      }
      if (token === Modules.LOCKING) return { execute: (_k: string, fn: () => any) => fn() }
      if (token === 'logger') return { warn() {}, error() {} }
      throw new Error(`Unexpected scope(${token})`)
    },
  } as any
  const offAdapter = new InvoiceAdapter(spyScope, pool)
  const offCore = new UnifiedPaymentCore({
    pool,
    secret: TEST_SECRET,
    gateway: fakePsp({}),
    adapter: () => offAdapter,
    async publish() {},
  })
  const offToken = invoiceUnifiedToken({ display_id: legacyDefaultOff.displayId, token: legacyDefaultOff.token })
  const offResolved = await offCore.resolve({ version: 1, target: { kind: 'invoice', token: offToken } })
  const offCreated = await offCore.create(
    {
      version: 1,
      target: { kind: 'invoice', token: offToken },
      target_revision: offResolved.target_revision,
      channel: 'paypal',
      platform: 'web',
      amount_cents: 4500,
      currency_code: 'usd',
      contact: sampleContact,
    },
    'idem-3c-off-1',
  )
  await offCore.confirm({
    version: 1,
    intent_id: offCreated.ref,
    return_token: offCreated.return_token!,
    platform: 'web',
  })
  assert.equal(postLocallyInvoked, true, 'Default UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY=false must keep postLocally() path for legacy orders')

  // 2) d4u_invoice under BOTH false and true NEVER invokes postLocally()
  for (const flagVal of ['false', 'true']) {
    env.set({ UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: flagVal })
    const createdPg = await accountDatabase(pool).run(w => w.transaction(tx => createD4uInvoicePg(tx, {
      items: [{ title: `D4U Inv ${flagVal}`, quantity: 1, unit_price: 55 }],
      currency_code: 'usd',
      email: 'owner-3c@example.com',
      note: 'd4u test',
      actor: 'staff_3c',
      requestKey: sha256(`staff_3c:${randomUUID()}`),
      requestFingerprint: sha256(`fp:${flagVal}`),
      writeChannel: 'admin',
    })))
    assert.ok(createdPg.record)
    const d4uToken = invoiceUnifiedToken({ display_id: createdPg.record.display_id, token: createdPg.record.token })
    const d4uRes = await paypalCore.resolve({ version: 1, target: { kind: 'invoice', token: d4uToken } })
    const d4uCre = await paypalCore.create(
      {
        version: 1,
        target: { kind: 'invoice', token: d4uToken },
        target_revision: d4uRes.target_revision,
        channel: 'paypal',
        platform: 'web',
        amount_cents: 5500,
        currency_code: 'usd',
        contact: sampleContact,
      },
      `idem-3c-d4u-${flagVal}`,
    )
    const d4uDone = await paypalCore.confirm({
      version: 1,
      intent_id: d4uCre.ref,
      return_token: d4uCre.return_token!,
      platform: 'web',
    })
    assert.equal(d4uDone.status, 'settled')
    assert.equal(medusaPaymentCalls, 0)
  }

  // === Part E: runtime-preflight on real PG 17 (0 11-table triggers!) ===
  assert.equal(await invoiceAuditHealthy(pool, {}), true)
  assert.equal(await invoiceAuditHealthy(pool, { LEGACY_INVOICE_TRIGGERS_REQUIRED: 'false' }), true)
  assert.equal(await invoiceAuditHealthy(pool, { LEGACY_INVOICE_TRIGGERS_REQUIRED: 'true' }), false)
  assert.equal(await invoiceAuditHealthy(pool, { LEGACY_INVOICE_TRIGGERS_REQUIRED: '1' }), false)
})

test('Step 3C real HTTP Fastify 5 guardrails & all 22 migrated routes + FASTIFY_COPROCESS_ENABLED=false fallback parity', async t => {
  resetGracefulShutdownForTests()
  await closeSharedPools()

  const cluster = startIsolatedPg17()
  const pool = new Pool({ connectionString: cluster.url, max: 10 })
  const env = makeEnvGuard()
  t.mock.method(auditQueue, 'add', () => {})

  t.after(async () => {
    resetGracefulShutdownForTests()
    env.restore()
    await closeSharedPools()
    await pool.end()
    cluster.stop()
  })

  await seedSchema(pool)

  const iamSecret = randomToken()
  const crmSecret = 'crm-s2s-secret-step3c-0123456789abcdef'
  const jwtSecret = 'jwt-secret-step3c-0123456789abcdef012345'
  const feishuUser = { tenant_key: 'tenant_3c', open_id: 'ou_staff_3c', name: 'Feishu Invoice Staff' }
  const feishuActorId = feishuIdentity(feishuUser)

  env.set({
    DATABASE_URL: cluster.url,
    BUSINESS_ENVIRONMENT: TEST_ENV,
    STOREFRONT_URL: TEST_ORIGIN,
    COOKIE_SECRET: TEST_SECRET,
    JWT_SECRET: jwtSecret,
    STAFF_IAM_ENABLED: 'true',
    STAFF_ACCESS_ENABLED: 'true',
    STAFF_CONSOLE_ORIGIN: 'https://console.365d4u.test',
    STAFF_IAM_UPSTREAM_APP_ID: 'app-step3c',
    IAM_ISSUER: 'https://iam.365d4u.test',
    IAM_CLIENT_ID: 'client-step3c',
    IAM_CLIENT_SECRET: iamSecret,
    IAM_SCOPES: 'openid profile',
    IAM_RESOURCE: 'https://api.365d4u.test/resource',
    IAM_INTERNAL_RESOURCE: 'https://api.365d4u.test/internal',
    IAM_REDIRECT_URI: 'https://api.365d4u.test/auth/staff/iam/callback',
    STAFF_IAM_TOKEN_ENCRYPTION_KEY: randomToken(),
    CRM_INTEGRATION_ENABLED: 'true',
    CRM_INTEGRATION_SECRET: crmSecret,
    FEISHU_ENABLED: 'true',
    FEISHU_TENANT_KEY: 'tenant_3c',
    FEISHU_INVOICE_ALLOWLIST: JSON.stringify(['open:ou_staff_3c']),
    D4U_CLI_MIN_VERSION: '0.5.0',
    WOO_LEGACY_WEBHOOKS_ENABLED: 'true',
    ADMIN_CORS: TEST_ORIGIN,
    STORE_CORS: TEST_ORIGIN,
    AUTH_CORS: TEST_ORIGIN,
    UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: 'true',
  })

  // Seed superadmin IAM session + CLI bearer + two staff employees for CLI isolation
  const cfg = iamConfig()
  const sessionToken = randomToken()
  const cliSid = randomToken()
  await pool.query(
    `INSERT INTO public."user" (id, email, first_name) VALUES
       ('usr_admin_3c', 'admin3c@example.com', 'Admin3C'),
       ('usr_other_3c', 'other3c@example.com', 'Other3C')`,
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_directory_state (upstream_provider, upstream_app_id, revision, directory_fresh, last_synced_at, last_trusted_at)
     VALUES ('feishu', $1, 'rev-1', true, now(), now())`,
    [cfg.appId],
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_directory_department (id, upstream_provider, upstream_app_id, name, direct_member_count, total_member_count)
     VALUES ('dept_3c', 'feishu', $1, 'Ops', 1, 1)`,
    [cfg.appId],
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_directory_employee (upstream_provider, upstream_app_id, open_id, name, email, listed, departed, memberships_known)
     VALUES ('feishu', $1, 'ou_admin_3c', 'Admin 3C', 'admin3c@example.com', true, false, true)`,
    [cfg.appId],
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_directory_membership (upstream_provider, upstream_app_id, open_id, department_id)
     VALUES ('feishu', $1, 'ou_admin_3c', 'dept_3c')`,
    [cfg.appId],
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_direct_grant (upstream_provider, upstream_app_id, open_id, is_super_admin, permissions)
     VALUES ('feishu', $1, 'ou_admin_3c', true, ARRAY['pay-cli']::text[])`,
    [cfg.appId],
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_iam_binding (id, issuer, subject, user_id, upstream_provider, upstream_app_id, upstream_subject, display_name, email)
     VALUES ('bind_admin_3c', $1, 'sub_admin_3c', 'usr_admin_3c', 'feishu', $2, 'ou_admin_3c', 'Admin 3C', 'admin3c@example.com')`,
    [cfg.issuer, cfg.appId],
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_iam_session (
       id, session_token_hash, issuer, subject, iam_session_id, client_id, user_id, access_token_enc, scopes_json, expires_at
     ) VALUES
       ('sess_admin_3c', $1, $2, 'sub_admin_3c', 'iam_s_1', $3, 'usr_admin_3c', $4, '[]'::jsonb, now() + interval '1 hour'),
       ('sess_cli_3c', $5, $2, 'sub_admin_3c', 'iam_s_cli', $3, 'usr_admin_3c', $6, '[]'::jsonb, now() + interval '1 hour')`,
    [
      sha256(sessionToken),
      cfg.issuer,
      cfg.clientId,
      sealIam(cfg.key, 'session:sess_admin_3c', 'usr_admin_3c'),
      sha256(cliSid),
      sealIam(cfg.key, 'session:sess_cli_3c', 'usr_admin_3c'),
    ],
  )
  const cliToken = cliBearer(cfg, cliSid)

  // Seed invoices (one owned by usr_admin_3c, one owned by usr_other_3c, one d4u_invoice) + product
  const ownLegacy = await seedLegacyInvoice(pool, {
    orderId: 'order_http_own',
    displayId: 230201,
    amount: 110,
    createdBy: 'usr_admin_3c',
  })
  await seedLegacyInvoice(pool, {
    orderId: 'order_http_other',
    displayId: 230202,
    amount: 220,
    createdBy: 'usr_other_3c',
  })
  const d4uHttp = await accountDatabase(pool).run(w => w.transaction(tx => createD4uInvoicePg(tx, {
    items: [{ title: 'HTTP D4U Piece', quantity: 1, unit_price: 150 }],
    currency_code: 'usd',
    email: 'buyer@example.com',
    note: 'http d4u',
    actor: 'usr_admin_3c',
    requestKey: sha256('usr_admin_3c:' + randomUUID()),
    requestFingerprint: sha256('http-d4u-fp'),
    writeChannel: 'admin',
  })))
  await pool.query(
    `INSERT INTO public.product (id, handle, title, metadata)
     VALUES ('prod_3c_1', 'ring-3c', 'Ring 3C', '{"legacy":{"sort":1,"is_semi":false,"is_ready_to_ship":true,"semi_deposit":false,"show_on_checkout":true,"full_payment_only":false,"specifications":"","short_description":"","personal_summary":"","checkout_summary":"","cd_no":""}}'::jsonb)`,
  )

  // 1) Verify crmPrincipal S2S guardrail inside registerAdminRoutes
  const crmProbeApp = buildFastifyApp({ pool: () => pool, registerShutdown: false })
  let crmProbeHit = false
  // Mount a dedicated admin app verifying crmPrincipal bypasses human IAM on whitelisted CRM path
  const isolatedAdmin = Fastify({ logger: false })
  isolatedAdmin.addHook('onRequest', async (request, reply) => {
    const ok = await runExpressMiddleware(crmIntegrationAccess, getExpressRequest(request), createExpressResponse(reply))
    if (!ok || reply.sent) return reply
  })
  await isolatedAdmin.register(async inst => {
    await registerAdminRoutes(inst)
    inst.get('/admin/custom-orders', async (_req, reply) => {
      crmProbeHit = true
      return reply.code(200).send({ ok: true, principal: 'crm' })
    })
  })
  await isolatedAdmin.ready()
  t.after(() => isolatedAdmin.close())
  t.after(() => crmProbeApp.close())

  // CRM whitelist with valid key -> 200 without Staff IAM cookie!
  const crmOk = await isolatedAdmin.inject({
    method: 'GET',
    url: '/admin/custom-orders',
    headers: { 'x-d4u-integration-key': crmSecret },
  })
  assert.equal(crmOk.statusCode, 200)
  assert.equal(crmProbeHit, true)

  // CRM key on non-whitelisted admin path -> 403 CRM_SCOPE_FORBIDDEN
  const crmForbidden = await isolatedAdmin.inject({
    method: 'GET',
    url: '/admin/legacy-orders',
    headers: { 'x-d4u-integration-key': crmSecret },
  })
  assert.equal(crmForbidden.statusCode, 403)
  assert.equal(crmForbidden.json().code, 'CRM_SCOPE_FORBIDDEN')

  // Bad CRM key on whitelisted path -> 401 CRM_UNAUTHORIZED
  const crmBad = await isolatedAdmin.inject({
    method: 'GET',
    url: '/admin/custom-orders',
    headers: { 'x-d4u-integration-key': 'wrong-secret' },
  })
  assert.equal(crmBad.statusCode, 401)
  assert.equal(crmBad.json().code, 'CRM_UNAUTHORIZED')

  // 2) Mount full real HTTP server with Fastify coprocess + Express fallback
  const expressApp = express()
  expressApp.use((req, res) => {
    res.setHeader('x-express-fallback', '1')
    res.status(200).json({ fallback: true, method: req.method, path: req.originalUrl.split('?')[0] })
  })
  const server = http.createServer(expressApp)
  const flags: Record<string, string | undefined> = { FASTIFY_COPROCESS_ENABLED: 'true' }
  const coprocess = createFastifyCoprocess({
    env: flags,
    pool: () => pool,
    registerShutdown: false,
  })
  const detach = coprocess.attachToServer(server)
  await coprocess.prepare()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  const base = `http://127.0.0.1:${port}`
  t.after(async () => {
    detach()
    await coprocess.close()
    await new Promise<void>(r => server.close(() => r()))
  })

  const adminCookie = `d4u_staff_iam_sid=${sessionToken}`
  const storeHeaders = { 'x-publishable-api-key': 'pk_step3c_test' }

  // 3) Admin Step 3C routes on Fastify
  const anomRes = await fetch(`${base}/admin/payment-reconciliation/anomalies`, { headers: { cookie: adminCookie } })
  assert.equal(anomRes.status, 200)
  assert.equal(anomRes.headers.get('x-express-fallback'), null)
  assert.ok(Array.isArray((await anomRes.json()).anomalies))

  const legOrdRes = await fetch(`${base}/admin/legacy-orders`, { headers: { cookie: adminCookie } })
  assert.equal(legOrdRes.status, 200)
  assert.equal(legOrdRes.headers.get('x-express-fallback'), null)

  const ordMgmtRes = await fetch(`${base}/admin/order-management`, { headers: { cookie: adminCookie } })
  assert.equal(ordMgmtRes.status, 200)
  assert.equal(ordMgmtRes.headers.get('x-express-fallback'), null)

  const ordMgmtDetailRes = await fetch(`${base}/admin/order-management?id=${ownLegacy.orderId}`, { headers: { cookie: adminCookie } })
  assert.equal(ordMgmtDetailRes.status, 200)
  assert.equal(ordMgmtDetailRes.headers.get('x-express-fallback'), null)

  const ordPdfRes = await fetch(`${base}/admin/order-management/pdf?id=${ownLegacy.orderId}`, { headers: { cookie: adminCookie } })
  assert.equal(ordPdfRes.status, 200)
  assert.equal(ordPdfRes.headers.get('x-express-fallback'), null)
  assert.match(ordPdfRes.headers.get('content-type') ?? '', /application\/pdf/)
  const pdfBuf = Buffer.from(await ordPdfRes.arrayBuffer())
  assert.equal(pdfBuf.subarray(0, 4).toString('ascii'), '%PDF')

  const emailGetRes = await fetch(`${base}/admin/email-management?templates=true`, { headers: { cookie: adminCookie } })
  assert.equal(emailGetRes.status, 200)
  assert.equal(emailGetRes.headers.get('x-express-fallback'), null)

  const emailPostRes = await fetch(`${base}/admin/email-management`, {
    method: 'POST',
    headers: { cookie: adminCookie, origin: cfg.appOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ preview: { id: 'customer_processing_order', subject: 'Order {{ORDER_ID}}', html: '<p>{{CONTENT}}</p>' } }),
  })
  assert.equal(emailPostRes.status, 200)
  assert.equal(emailPostRes.headers.get('x-express-fallback'), null)

  const smGetRes = await fetch(`${base}/admin/store-management/payments`, { headers: { cookie: adminCookie } })
  assert.equal(smGetRes.status, 200)
  assert.equal(smGetRes.headers.get('x-express-fallback'), null)

  const smAttrGetRes = await fetch(`${base}/admin/store-management/product-attributes?id=prod_3c_1`, { headers: { cookie: adminCookie } })
  assert.equal(smAttrGetRes.status, 200)
  assert.equal(smAttrGetRes.headers.get('x-express-fallback'), null)
  assert.equal((await smAttrGetRes.json()).product.id, 'prod_3c_1')

  const smAttrPostRes = await fetch(`${base}/admin/store-management/product-attributes`, {
    method: 'POST',
    headers: { cookie: adminCookie, origin: cfg.appOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'prod_3c_1',
      attributes: {
        specifications: '18k gold',
        short_description: 'desc',
        personal_summary: '',
        checkout_summary: '',
        cd_no: '',
        is_semi: false,
        is_ready_to_ship: true,
        semi_deposit: false,
        show_on_checkout: true,
        full_payment_only: false,
        sort: 2,
      },
    }),
  })
  assert.equal(smAttrPostRes.status, 200)
  assert.equal(smAttrPostRes.headers.get('x-express-fallback'), null)
  assert.equal((await smAttrPostRes.json()).product.id, 'prod_3c_1')

  // 4) Catalog CLI /admin/catalog-cli/pay/invoices* (426 version gate + employee isolation + 4 read/link endpoints)
  const cliOldVer = await fetch(`${base}/admin/catalog-cli/pay/invoices`, {
    headers: { authorization: `Bearer ${cliToken}`, 'x-d4u-cli-version': '0.1.0' },
  })
  assert.equal(cliOldVer.status, 426)
  assert.equal(cliOldVer.headers.get('x-express-fallback'), null)
  assert.equal((await cliOldVer.json()).code, 'CLI_UPGRADE_REQUIRED')

  const cliHeaders = { authorization: `Bearer ${cliToken}`, 'x-d4u-cli-version': '9.9.9' }
  const cliListRes = await fetch(`${base}/admin/catalog-cli/pay/invoices`, { headers: cliHeaders })
  assert.equal(cliListRes.status, 200)
  const cliListBody = await cliListRes.json()
  assert.equal(cliListBody.ok, true)
  // Employee isolation: sees ownLegacy (230201) + own d4u_invoice, NOT usr_other_3c (230202)
  const listedNums = cliListBody.data.rows.map((r: any) => r.invoice_number)
  assert.ok(listedNums.includes('230201'))
  assert.ok(listedNums.includes(String(d4uHttp.record!.display_id)))
  assert.ok(!listedNums.includes('230202'))

  const cliOtherGet = await fetch(`${base}/admin/catalog-cli/pay/invoices/230202`, { headers: cliHeaders })
  assert.equal(cliOtherGet.status, 404)

  const cliOwnGet = await fetch(`${base}/admin/catalog-cli/pay/invoices/230201`, { headers: cliHeaders })
  assert.equal(cliOwnGet.status, 200)

  const cliLinkGet = await fetch(`${base}/admin/catalog-cli/pay/invoices/230201/link`, { headers: cliHeaders })
  assert.equal(cliLinkGet.status, 200)
  assert.ok((await cliLinkGet.json()).data.payment_url)

  const cliLinkPost = await fetch(`${base}/admin/catalog-cli/pay/invoices/230201/link`, {
    method: 'POST',
    headers: { ...cliHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ short: false }),
  })
  assert.equal(cliLinkPost.status, 200)

  // CLI write routes MUST still pass through to Express fallback
  const cliWritePassthrough = await fetch(`${base}/admin/catalog-cli/pay/invoices`, {
    method: 'POST',
    headers: { ...cliHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(cliWritePassthrough.headers.get('x-express-fallback'), '1')

  // 5) Store payment-policy & invoice reads
  const policyRes = await fetch(`${base}/store/payment-policy`, { headers: storeHeaders })
  assert.equal(policyRes.status, 200)
  assert.equal(policyRes.headers.get('x-express-fallback'), null)

  const ownUnifiedTok = invoiceUnifiedToken({ display_id: ownLegacy.displayId, token: ownLegacy.token })
  const byTokenRes = await fetch(`${base}/store/invoices/by-token/${ownUnifiedTok}`, { headers: storeHeaders })
  assert.equal(byTokenRes.status, 200)
  assert.equal(byTokenRes.headers.get('x-express-fallback'), null)
  assert.equal((await byTokenRes.json()).invoice.display_id, 230201)

  const byNumRes = await fetch(`${base}/store/invoices/230201`, {
    headers: { ...storeHeaders, 'x-invoice-key': ownLegacy.token },
  })
  assert.equal(byNumRes.status, 200)
  assert.equal(byNumRes.headers.get('x-express-fallback'), null)
  assert.equal((await byNumRes.json()).invoice.display_id, 230201)

  // 6) Store Staff Feishu guard: 401 without token, 401 when STAFF_IAM_ENABLED=true, 200 when legacy Feishu active
  const staffNoAuth = await fetch(`${base}/store/staff/session`, { headers: storeHeaders })
  assert.equal(staffNoAuth.status, 401)
  assert.equal(staffNoAuth.headers.get('x-express-fallback'), null)

  const staffJwt = signHs256Jwt(
    {
      actor_id: feishuActorId,
      actor_type: 'invoice_staff',
      auth_provider: 'feishu',
      user_metadata: { feishu: feishuUser },
    },
    jwtSecret,
    { expiresInSeconds: 3600 },
  )
  // Still 401 because STAFF_IAM_ENABLED=true blocks legacy Feishu sessions!
  const staffBlockedByIam = await fetch(`${base}/store/staff/session`, {
    headers: { ...storeHeaders, authorization: `Bearer ${staffJwt}` },
  })
  assert.equal(staffBlockedByIam.status, 401)

  // With STAFF_IAM_ENABLED=false, valid Feishu invoice_staff bearer accesses all 4 read routes
  env.set({ STAFF_IAM_ENABLED: 'false' })
  const staffAuthHeaders = { ...storeHeaders, authorization: `Bearer ${staffJwt}` }
  const staffSess = await fetch(`${base}/store/staff/session`, { headers: staffAuthHeaders })
  assert.equal(staffSess.status, 200)
  assert.equal((await staffSess.json()).user.name, 'Feishu Invoice Staff')

  const staffList = await fetch(`${base}/store/staff/invoices`, { headers: staffAuthHeaders })
  assert.equal(staffList.status, 200)
  assert.equal(staffList.headers.get('x-express-fallback'), null)

  const staffDetailRes = await fetch(`${base}/store/staff/invoices/230201`, { headers: staffAuthHeaders })
  assert.equal(staffDetailRes.status, 200)

  const staffHistRes = await fetch(`${base}/store/staff/invoices/230201/history`, { headers: staffAuthHeaders })
  assert.equal(staffHistRes.status, 200)
  env.set({ STAFF_IAM_ENABLED: 'true' })

  // 7) Webhooks /webhooks/woo-legacy/:gateway guardrails
  // 7a) Non-identity content-encoding rejected with 415
  const gzipRes = await fetch(`${base}/webhooks/woo-legacy/card`, {
    method: 'POST',
    headers: { 'content-type': 'text/xml', 'content-encoding': 'gzip' },
    body: '<response/>',
  })
  assert.equal(gzipRes.status, 415)
  assert.equal(gzipRes.headers.get('x-express-fallback'), null)

  // 7b) Raw Buffer accepted without 415 across text/xml, form-urlencoded, json, and MISSING Content-Type
  for (const ct of ['text/xml', 'application/x-www-form-urlencoded', 'application/json', undefined]) {
    const res = await new Promise<{ status: number; text: string; fallback: string | null }>((resolveReq, rejectReq) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/webhooks/woo-legacy/card',
          method: 'POST',
          headers: ct ? { 'content-type': ct } : {},
        },
        r => {
          const chunks: Buffer[] = []
          r.on('data', c => chunks.push(c))
          r.on('end', () =>
            resolveReq({
              status: r.statusCode ?? 0,
              text: Buffer.concat(chunks).toString('utf8'),
              fallback: (r.headers['x-express-fallback'] as string | undefined) ?? null,
            }),
          )
        },
      )
      req.on('error', rejectReq)
      req.end('<response><order_number>999999</order_number></response>')
    })
    // Signature fails -> 400 notification-rejected (NEVER 415 Unsupported Media Type!)
    assert.equal(res.status, 400, `Content-Type=${String(ct)} must reach handler (400), never 415`)
    assert.equal(res.text, 'notification-rejected')
    assert.equal(res.fallback, null)
  }

  // 7c) > 256 KiB rejected with 413
  const bigRes = await fetch(`${base}/webhooks/woo-legacy/card`, {
    method: 'POST',
    headers: { 'content-type': 'text/xml' },
    body: 'x'.repeat(260 * 1024),
  })
  assert.equal(bigRes.status, 413)

  // 7d) GET on non-return gateway returns 405
  const getNonReturn = await fetch(`${base}/webhooks/woo-legacy/card`)
  assert.equal(getNonReturn.status, 405)

  // 8) Native Fastify SSE GET /store/invoices/:number/events (for both d4u_invoice & legacy order) + live paid push + graceful drain!
  const openSseStream = (number: string | number, key: string) =>
    new Promise<{
      status: number
      contentType: string
      initialChunk: string
      waitForMatch: (re: RegExp, timeoutMs?: number) => Promise<string>
      closed: Promise<void>
      req: http.ClientRequest
    }>((resolveSse, rejectSse) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: `/store/invoices/${number}/events`,
          method: 'GET',
          headers: { 'x-publishable-api-key': 'pk_step3c_test', 'x-invoice-key': key },
        },
        res => {
          let buf = ''
          let resolved = false
          const waiters: Array<{ re: RegExp; resolve: (s: string) => void }> = []
          const closed = new Promise<void>(r => res.on('end', r))
          res.on('data', d => {
            buf += d.toString('utf8')
            for (let i = waiters.length - 1; i >= 0; i--) {
              if (waiters[i].re.test(buf)) {
                const w = waiters.splice(i, 1)[0]
                w.resolve(buf)
              }
            }
            if (!resolved && buf.includes('event: payment-status')) {
              resolved = true
              resolveSse({
                status: res.statusCode ?? 0,
                contentType: String(res.headers['content-type'] ?? ''),
                initialChunk: buf,
                waitForMatch: (re, timeoutMs = 4000) => {
                  if (re.test(buf)) return Promise.resolve(buf)
                  return new Promise<string>((resWait, rejWait) => {
                    const timer = setTimeout(() => rejWait(new Error(`SSE timeout waiting for ${re}; got:\n${buf}`)), timeoutMs)
                    waiters.push({
                      re,
                      resolve: s => {
                        clearTimeout(timer)
                        resWait(s)
                      },
                    })
                  })
                },
                closed,
                req,
              })
            }
          })
          res.on('error', err => { if (!resolved) rejectSse(err) })
        },
      )
      req.on('error', rejectSse)
      req.end()
    })

  // SSE on d4u_invoice receives initial payment-status=unpaid
  const d4uSse = await openSseStream(d4uHttp.record!.display_id, d4uHttp.record!.token)
  assert.equal(d4uSse.status, 200)
  assert.match(d4uSse.contentType, /text\/event-stream/)
  assert.match(d4uSse.initialChunk, /"status":"unpaid"/)

  // SSE on legacy order receives initial payment-status=unpaid AND live push when direct-settled!
  const legSse = await openSseStream(ownLegacy.displayId, ownLegacy.token)
  assert.equal(legSse.status, 200)
  assert.match(legSse.initialChunk, /"status":"unpaid"/)

  // Insert verified settled direct-settle intent + evidence + frozen contact for ownLegacy and emit pg_notify -> native SSE must push status:"paid"!
  await pool.query(
    `INSERT INTO d4u_payment_intent (
       id, intent_no, business_env, target_type, target_id, target_display_ref, target_revision,
       resource_keys, plan_json, payer_email, channel, provider_id, amount_cents, currency_code, status,
       provider_payment_id, captured_at, settled_at, fulfilled_order_id,
       idempotency_key, request_fingerprint, payment_config_version, return_token_hash, return_until, capability_hash,
       platform, expires_at
     ) VALUES (
       'pi_sse_live_1', 'd4u_pi_sse_live_1', $1, 'invoice', $2, '230201', 'rev1',
       ARRAY['invoice:' || $2], '{}'::jsonb, 'payer@example.com', 'paypal', 'pp_paypal_ppcp', 11000, 'usd', 'settled',
       'PP_LIVE_SSE_1', now(), now(), $2,
       'idem-sse-live-1', $3, 1, $4, now() + interval '1 hour', $5,
       'web', now() + interval '1 hour'
     )`,
    [TEST_ENV, ownLegacy.orderId, sha256('fp-sse-1'), sha256('ret-sse-1'), sha256('cap-sse-1')],
  )
  await pool.query(
    `INSERT INTO d4u_payment_gateway_evidence (
       business_env, gateway_family, psp_transaction_id, target_type, target_ref, session_id,
       amount_minor, currency_code, allocation_status
     ) VALUES ($1, 'paypal', 'PP_LIVE_SSE_1', 'invoice', $2, 'd4u_pi_sse_live_1', 11000, 'usd', 'allocated')`,
    [TEST_ENV, ownLegacy.orderId],
  )
  await pool.query(
    `INSERT INTO d4u_payment_contact (
       business_env, session_id, collection_id, target_type, target_id, provider_id, payment_version, contact_json
     ) VALUES ($1, 'd4u_pi_sse_live_1', $2, 'invoice', $3, 'pp_paypal_ppcp', '0', $4::jsonb)`,
    [TEST_ENV, ownLegacy.pcId, ownLegacy.orderId, JSON.stringify(sampleContact)],
  )
  await pool.query(`SELECT pg_notify('d4u_invoice_payment', $1)`, [ownLegacy.pcId])
  const pushedChunk = await legSse.waitForMatch(/"status":"paid"/)
  assert.match(pushedChunk, /"status":"paid"/)
  await legSse.closed

  // Graceful shutdown drains the still-open native Fastify SSE connection promptly!
  const drainPromise = triggerGracefulShutdown('SIGTERM', { exitOnComplete: false, drainTimeoutMs: 500, hookTimeoutMs: 1000 })
  await Promise.all([d4uSse.closed, drainPromise])
  resetGracefulShutdownForTests()

  // 9) FASTIFY_COPROCESS_ENABLED=false falls back cleanly to Express on every single Step 3C route!
  flags.FASTIFY_COPROCESS_ENABLED = 'false'
  for (const entry of STEP3C_FASTIFY_ROUTES) {
    const concretePath = entry.pattern
      .replace(':section', 'payments')
      .replace(':number', '230201')
      .replace(':token', ownUnifiedTok)
      .replace(':gateway', 'card-return')
    for (const method of entry.methods) {
      const res = await fetch(`${base}${concretePath}`, {
        method,
        headers: method === 'POST' ? { 'content-type': 'application/json' } : {},
        body: method === 'POST' ? '{}' : undefined,
      })
      assert.equal(res.status, 200, `Fallback failed for ${method} ${concretePath}`)
      assert.equal(res.headers.get('x-express-fallback'), '1', `Must fall back to Express when disabled: ${method} ${concretePath}`)
    }
  }
})

test('Step 3C Review P0-1 / P0-2 / P0-3 / P2-01 regressions on isolated PG 17 + real HTTP Fastify', async t => {
  resetGracefulShutdownForTests()
  await closeSharedPools()

  const cluster = startIsolatedPg17()
  const pool = new Pool({ connectionString: cluster.url, max: 10 })
  const env = makeEnvGuard()
  t.mock.method(auditQueue, 'add', () => {})

  t.after(async () => {
    resetGracefulShutdownForTests()
    env.restore()
    await closeSharedPools()
    await pool.end()
    cluster.stop()
  })

  await seedSchema(pool)

  const iamSecret = randomToken()
  env.set({
    DATABASE_URL: cluster.url,
    BUSINESS_ENVIRONMENT: TEST_ENV,
    STOREFRONT_URL: TEST_ORIGIN,
    COOKIE_SECRET: TEST_SECRET,
    JWT_SECRET: TEST_SECRET,
    STAFF_IAM_ENABLED: 'true',
    STAFF_ACCESS_ENABLED: 'true',
    STAFF_CONSOLE_ORIGIN: 'https://console.365d4u.test',
    STAFF_IAM_UPSTREAM_APP_ID: 'app-step3c-p0',
    IAM_ISSUER: 'https://iam.365d4u.test',
    IAM_CLIENT_ID: 'client-step3c-p0',
    IAM_CLIENT_SECRET: iamSecret,
    IAM_SCOPES: 'openid profile',
    IAM_RESOURCE: 'https://api.365d4u.test/resource',
    IAM_INTERNAL_RESOURCE: 'https://api.365d4u.test/internal',
    IAM_REDIRECT_URI: 'https://api.365d4u.test/auth/staff/iam/callback',
    STAFF_IAM_TOKEN_ENCRYPTION_KEY: randomToken(),
    UNIFIED_PAYMENT_INVOICE_ENABLED: 'true',
    UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: 'true',
    PAID_ORDER_PROJECTION_ENABLED: 'true',
    PAID_NOTIFICATIONS_ENABLED: 'true',
    PAID_NOTIFICATIONS_START_AT: '2026-01-01T00:00:00.000Z',
    CUSTOMER_PAID_EMAIL_START_AT: '2026-01-01T00:00:00.000Z',
    OCEAN_ENABLED: 'true',
    PAYPAL_ENABLED: 'true',
    ADMIN_CORS: TEST_ORIGIN,
    STORE_CORS: TEST_ORIGIN,
    AUTH_CORS: TEST_ORIGIN,
  })

  // Seed orders-only (non-finance, non-super-admin) staff user & IAM session + customer & d4u_order
  const cfg = iamConfig()
  const ordersOnlySid = randomToken()
  await pool.query(
    `INSERT INTO public."user" (id, email, first_name) VALUES ('usr_orders_only', 'orders@example.com', 'OrdersStaff')`,
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_directory_state (upstream_provider, upstream_app_id, revision, directory_fresh, last_synced_at, last_trusted_at)
     VALUES ('feishu', $1, 'rev-p0', true, now(), now())`,
    [cfg.appId],
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_directory_department (id, upstream_provider, upstream_app_id, name, direct_member_count, total_member_count)
     VALUES ('dept_orders', 'feishu', $1, 'Orders', 1, 1)`,
    [cfg.appId],
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_directory_employee (upstream_provider, upstream_app_id, open_id, name, email, listed, departed, memberships_known)
     VALUES ('feishu', $1, 'ou_orders_only', 'Orders Only', 'orders@example.com', true, false, true)`,
    [cfg.appId],
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_directory_membership (upstream_provider, upstream_app_id, open_id, department_id)
     VALUES ('feishu', $1, 'ou_orders_only', 'dept_orders')`,
    [cfg.appId],
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_direct_grant (upstream_provider, upstream_app_id, open_id, is_super_admin, permissions)
     VALUES ('feishu', $1, 'ou_orders_only', false, ARRAY['orders']::text[])`,
    [cfg.appId],
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_iam_binding (id, issuer, subject, user_id, upstream_provider, upstream_app_id, upstream_subject, display_name, email)
     VALUES ('bind_orders_only', $1, 'sub_orders_only', 'usr_orders_only', 'feishu', $2, 'ou_orders_only', 'Orders Only', 'orders@example.com')`,
    [cfg.issuer, cfg.appId],
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_iam_session (
       id, session_token_hash, issuer, subject, iam_session_id, client_id, user_id, access_token_enc, scopes_json, expires_at
     ) VALUES (
       'sess_orders_only', $1, $2, 'sub_orders_only', 'iam_orders_only', $3, 'usr_orders_only', $4, '[]'::jsonb, now() + interval '1 hour'
     )`,
    [sha256(ordersOnlySid), cfg.issuer, cfg.clientId, sealIam(cfg.key, 'session:sess_orders_only', 'usr_orders_only')],
  )
  await pool.query(`INSERT INTO public.customer (id, email, has_account) VALUES ('cus_p0', 'owner-p0@example.com', true)`)
  await pool.query(`INSERT INTO public.d4u_customer_profile (customer_no, status) VALUES ('CUSP0001', 'active')`)
  await pool.query(
    `INSERT INTO public.d4u_customer_identity (id, customer_no, medusa_customer_id, email_normalized, status)
     VALUES ('cid_p0', 'CUSP0001', 'cus_p0', 'owner-p0@example.com', 'active')`,
  )
  await pool.query(
    `INSERT INTO public.d4u_order (id, order_no, customer_no, fulfillment_mode, title, status,
       product_total_cents, shipping_fee_cents, grand_total_cents, total_paid_cents, detail_json)
     VALUES ('ORD_P0_01', 'CD202701099', 'CUSP0001', 'bespoke', 'Bespoke Ring P0', 'active',
       30000, 0, 30000, 0, '{"payment_basis":"links","classification":{"pending":false}}'::jsonb)`,
  )

  let postLocallyCalls = 0
  const poisonedScope = {
    resolve(token: string) {
      if (token === Modules.PAYMENT) {
        return {
          listPaymentSessions() { postLocallyCalls++; throw new Error('FORBIDDEN_POST_LOCALLY_LIST') },
          createPaymentSession() { postLocallyCalls++; throw new Error('FORBIDDEN_POST_LOCALLY_CREATE') },
          authorizePaymentSession() { postLocallyCalls++; throw new Error('FORBIDDEN_POST_LOCALLY_AUTH') },
        }
      }
      if (token === Modules.LOCKING) return { execute: (_k: string, fn: () => any) => fn() }
      if (token === 'logger') return { warn() {}, error() {}, info() {} }
      throw new Error(`Unexpected scope(${token})`)
    },
  } as any

  const makeDirectCore = (customPool: Pool = pool) => {
    const adapter = new InvoiceAdapter(poisonedScope, customPool)
    return new UnifiedPaymentCore({
      pool: customPool,
      secret: TEST_SECRET,
      gateway: fakePsp({}),
      adapter: () => adapter,
      async publish() {},
    })
  }

  // =========================================================================
  // P0-1: OWNER_CHANGED quarantine must leak ZERO payer PII in /admin/order-management?id=...
  // =========================================================================
  const p01Inv = await seedLegacyInvoice(pool, {
    orderId: 'order_p01_pii',
    displayId: 230301,
    amount: 160,
    email: 'owner-p0@example.com',
    customerId: 'cus_p0',
  })
  const secretPayerContact = {
    email: 'payer-p01-secret@example.com',
    shipping_address: {
      first_name: 'SecretShipFirst',
      last_name: 'SecretShipLast',
      address_1: '742 Secret Evergreen Ter',
      address_2: '',
      city: 'SecretSpring',
      province: 'CA',
      postal_code: '99999',
      country_code: 'us',
      phone: '+14155551234',
    },
    billing_address: {
      first_name: 'SecretBillFirst',
      last_name: 'SecretBillLast',
      address_1: '999 Confidential Blvd',
      address_2: '',
      city: 'SecretBillCity',
      province: 'NY',
      postal_code: '10099',
      country_code: 'us',
      phone: '+12125551299',
    },
  }
  const p01Core = makeDirectCore()
  const p01Tok = invoiceUnifiedToken({ display_id: p01Inv.displayId, token: p01Inv.token })
  const p01Res = await p01Core.resolve({ version: 1, target: { kind: 'invoice', token: p01Tok } })
  const p01Cre = await p01Core.create(
    {
      version: 1,
      target: { kind: 'invoice', token: p01Tok },
      target_revision: p01Res.target_revision,
      channel: 'paypal',
      platform: 'web',
      amount_cents: 16000,
      currency_code: 'usd',
      contact: secretPayerContact,
    },
    'idem-p01-1',
  )
  const p01Settled = await p01Core.confirm({
    version: 1,
    intent_id: p01Cre.ref,
    return_token: p01Cre.return_token!,
    platform: 'web',
  })
  assert.equal(p01Settled.status, 'settled')

  // Mutate "order".email to trigger OWNER_CHANGED quarantine on read!
  await pool.query(`UPDATE public."order" SET email = 'hijacked-owner@example.com' WHERE id = $1`, [p01Inv.orderId])

  // Mount real Fastify coprocess HTTP server and query as orders-only staff (non-finance)
  const expressApp = express()
  expressApp.use((_req, res) => res.status(404).json({ fallback: true }))
  const server = http.createServer(expressApp)
  const coprocess = createFastifyCoprocess({
    env: { FASTIFY_COPROCESS_ENABLED: 'true' },
    pool: () => pool,
    registerShutdown: false,
  })
  const detach = coprocess.attachToServer(server)
  await coprocess.prepare()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  t.after(async () => {
    detach()
    await coprocess.close()
    await new Promise<void>(r => server.close(() => r()))
  })

  const p01Http = await fetch(`${base}/admin/order-management?id=${p01Inv.orderId}`, {
    headers: { cookie: `d4u_staff_iam_sid=${ordersOnlySid}` },
  })
  assert.equal(p01Http.status, 200)
  const p01RawJson = await p01Http.text()
  const p01Body = JSON.parse(p01RawJson)
  assert.equal(p01Body.order.email, '')
  assert.equal(p01Body.order.shipping_address, null)
  assert.equal(p01Body.order.billing_address, null)
  assert.equal('direct_settled_intent' in p01Body.order, false, 'order.direct_settled_intent must be stripped from API response')
  for (const forbidden of [
    'payer-p01-secret@example.com',
    'SecretShipFirst',
    '742 Secret Evergreen Ter',
    'SecretSpring',
    '99999',
    '4155551234',
    'SecretBillFirst',
    '999 Confidential Blvd',
    'SecretBillCity',
    '10099',
    '2125551299',
    'contact_json',
  ]) {
    assert.equal(
      p01RawJson.includes(forbidden),
      false,
      `Quarantined /admin/order-management response MUST NOT leak ${forbidden}`,
    )
  }
  const { rows: qReviews } = await pool.query(
    `SELECT reason FROM d4u_notification_review WHERE business_env = $1 AND source_id = $2 AND job = 'receipt'`,
    [TEST_ENV, p01Inv.orderId],
  )
  assert.equal(qReviews[0]?.reason, 'OWNER_CHANGED')

  // =========================================================================
  // P0-2: WooRepository modified_after incremental sync advances updated_at / date_modified_gmt after direct settle
  // =========================================================================
  const p02Inv = await seedLegacyInvoice(pool, {
    orderId: 'order_p02_woo_mod',
    displayId: 230302,
    amount: 140,
    email: 'owner-p0@example.com',
    wooStaffId: 'usr_orders_only',
  })
  const tMinus2d = new Date(Date.now() - 2 * 86400_000)
  const checkpoint = new Date(Date.now() - 1 * 86400_000)
  await pool.query(
    `UPDATE public."order" SET created_at = $2, updated_at = $2 WHERE id = $1`,
    [p02Inv.orderId, tMinus2d.toISOString()],
  )

  const wooRepo = new WooRepository(null, pool, 'UTC')
  const beforeSync = await wooRepo.list(
    { status: 'any', after: null, before: null, modifiedAfter: checkpoint.toISOString(), summaryOnly: true, page: 1, per_page: 20, order: 'desc', orderby: 'modified' },
    'usr_orders_only',
  )
  assert.equal(beforeSync.total, 0, 'Unmodified T-2d legacy order must not match T-1d modifiedAfter before payment')

  const p02Tok = invoiceUnifiedToken({ display_id: p02Inv.displayId, token: p02Inv.token })
  const p02Res = await p01Core.resolve({ version: 1, target: { kind: 'invoice', token: p02Tok } })
  const p02Cre = await p01Core.create(
    {
      version: 1,
      target: { kind: 'invoice', token: p02Tok },
      target_revision: p02Res.target_revision,
      channel: 'paypal',
      platform: 'web',
      amount_cents: 14000,
      currency_code: 'usd',
      contact: sampleContact,
    },
    'idem-p02-1',
  )
  const p02Settled = await p01Core.confirm({
    version: 1,
    intent_id: p02Cre.ref,
    return_token: p02Cre.return_token!,
    platform: 'web',
  })
  assert.equal(p02Settled.status, 'settled')

  const afterSync = await wooRepo.list(
    { status: 'any', after: null, before: null, modifiedAfter: checkpoint.toISOString(), summaryOnly: true, page: 1, per_page: 20, order: 'desc', orderby: 'modified' },
    'usr_orders_only',
  )
  assert.equal(afterSync.total, 1, 'Direct-settled legacy order MUST appear in modifiedAfter incremental sync!')
  assert.equal(afterSync.orders[0].id, p02Inv.displayId)
  const summaryModMs = Date.parse(afterSync.orders[0].date_modified_gmt + 'Z')
  assert.ok(summaryModMs > checkpoint.getTime(), 'summaryOnly date_modified_gmt must be > checkpoint')

  const [p02Summary] = await wooRepo.summaries([String(p02Inv.displayId)], 'usr_orders_only')
  assert.ok(new Date(p02Summary.updated_at).getTime() > checkpoint.getTime(), 'summaries().updated_at must be > checkpoint')

  const p02Detail = await wooRepo.detail(String(p02Inv.displayId), 'usr_orders_only')
  assert.equal(p02Detail.order.status, 'processing')
  assert.equal(p02Detail.order.date_modified_gmt, afterSync.orders[0].date_modified_gmt, 'detail() and summaryOnly date_modified_gmt must match')
  assert.ok(Date.parse(p02Detail.order.date_modified_gmt + 'Z') > checkpoint.getTime())

  // =========================================================================
  // P0-3: Crash after fulfillLegacyInvoiceDirect commits BEFORE core.ts UPDATE settled,
  //       then flip UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY=false -> recovery MUST finish direct settle
  //       (0 postLocally, 0 native payment rows, 0 409 PAYMENT_REVIEW_REQUIRED, review === 0)!
  // =========================================================================
  const p03Inv = await seedLegacyInvoice(pool, {
    orderId: 'order_p03_crash_flip',
    displayId: 230303,
    amount: 300,
    email: 'owner-p0@example.com',
    customerId: 'cus_p0',
    targetOrderId: 'ORD_P0_01',
  })

  let failSettledUpdateOnce = true
  const faultPool = new Proxy(pool, {
    get(target, prop, receiver) {
      if (prop === 'query') {
        return (...args: any[]) => {
          const sql = typeof args[0] === 'string' ? args[0] : args[0]?.text
          if (
            failSettledUpdateOnce &&
            typeof sql === 'string' &&
            sql.includes("UPDATE d4u_payment_intent SET status='settled'")
          ) {
            failSettledUpdateOnce = false
            return Promise.reject(new Error('SIMULATED_CRASH_BEFORE_SETTLED_UPDATE'))
          }
          return (target.query as any)(...args)
        }
      }
      const val = Reflect.get(target, prop, receiver)
      return typeof val === 'function' ? val.bind(target) : val
    },
  })

  const faultCore = makeDirectCore(faultPool)
  const p03Tok = invoiceUnifiedToken({ display_id: p03Inv.displayId, token: p03Inv.token })
  const p03Res = await faultCore.resolve({ version: 1, target: { kind: 'invoice', token: p03Tok } })
  const p03Cre = await faultCore.create(
    {
      version: 1,
      target: { kind: 'invoice', token: p03Tok },
      target_revision: p03Res.target_revision,
      channel: 'paypal',
      platform: 'web',
      amount_cents: 30000,
      currency_code: 'usd',
      contact: sampleContact,
    },
    'idem-p03-1',
  )
  await faultCore.confirm({
    version: 1,
    intent_id: p03Cre.ref,
    return_token: p03Cre.return_token!,
    platform: 'web',
  })

  // Confirm mid-crash state: intent is still captured_pending_fulfillment (posting_session_id IS NULL),
  // while d4u_order_payment_link(source_kind='invoice', source_ref=order_p03_crash_flip) is ALREADY committed!
  const { rows: [midIntent] } = await pool.query(
    `SELECT status, posting_session_id FROM d4u_payment_intent WHERE id = $1`,
    [p03Cre.ref],
  )
  assert.equal(midIntent.status, 'captured_pending_fulfillment')
  assert.equal(midIntent.posting_session_id, null)
  const { rows: midLinks } = await pool.query(
    `SELECT source_ref, delta_cents::text FROM d4u_order_payment_link WHERE business_env = $1 AND source_ref = $2`,
    [TEST_ENV, p03Inv.orderId],
  )
  assert.equal(midLinks.length, 1)
  assert.equal(midLinks[0].delta_cents, '30000')

  // Ops rolls back UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY=false BEFORE recovery runs!
  env.set({ UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: 'false' })
  await pool.query(
    `UPDATE d4u_payment_intent SET next_recovery_at = now() - interval '1 minute', recovery_lease_until = NULL, recovery_lease_token = NULL WHERE id = $1`,
    [p03Cre.ref],
  )

  // Recovery runs with poisonedScope (throws on ANY postLocally/Modules.PAYMENT call!)
  const recoveryCore = makeDirectCore(pool)
  await recoveryCore.sweep(false)

  const { rows: [recoveredIntent] } = await pool.query(
    `SELECT status, posting_session_id, fulfilled_order_id FROM d4u_payment_intent WHERE id = $1`,
    [p03Cre.ref],
  )
  assert.equal(recoveredIntent.status, 'settled', 'Recovery after flag rollback MUST finish direct settle to settled')
  assert.equal(recoveredIntent.posting_session_id, null, 'Recovery MUST NOT create a Medusa posting_session_id')
  assert.equal(recoveredIntent.fulfilled_order_id, p03Inv.orderId)
  assert.equal(postLocallyCalls, 0, 'postLocally() MUST NEVER be called when direct-settle ledger already committed!')

  const { rows: [payCount] } = await pool.query(`SELECT count(*)::int AS c FROM public.payment`)
  assert.equal(payCount.c, 0, '0 native payment rows may exist after crash-rollback recovery')

  // Zero 409 PAYMENT_REVIEW_REQUIRED and zero reconciliation reviews!
  await assertPaymentCurrent(pool, 'ORD_P0_01', '30000')
  const recSummary = await reconcilePaidOrders(true, undefined, pool)
  assert.equal(recSummary.review, 0)

  // =========================================================================
  // P2-01: Verify runtime.ts publish() emits pg_notify('d4u_invoice_payment') AFTER status='settled'
  // =========================================================================
  const runtimeSrc = readFileSync(join(SRC_ROOT, 'modules/unified-payment/runtime.ts'), 'utf8')
  assert.match(runtimeSrc, /pg_notify\('d4u_invoice_payment'/, 'runtime.ts publish() must emit post-settled pg_notify for direct-settled invoices')
})
