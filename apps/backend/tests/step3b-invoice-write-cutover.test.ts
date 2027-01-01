import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import express from 'express'
import { Pool } from 'pg'
import { GracefulShutdownServer, Modules } from '@medusajs/framework/utils'

import * as coreFlows from '@medusajs/medusa/core-flows'
import { closeSharedPools } from '../src/db/pool'
import { resetGracefulShutdownForTests } from '../src/lib/graceful-shutdown'
import {
  createD4uInvoicePg,
  findD4uInvoiceByDisplayId,
  findD4uInvoiceById,
  invoiceWriteChannels,
  invoiceWriteMode,
  loadLegacyInvoiceOrderSnapshotPg,
  originForInvoiceWriteChannel,
  parseMajorToCents,
  parseMajorToCentsBigInt,
  resolveInvoiceWriteChannel,
  shouldWriteD4uInvoice,
  updateD4uInvoicePaymentPolicyPg,
} from '../src/lib/invoice-pg'
import {
  beginInvoicePayment,
  changeInvoicePaymentMethod,
  completeInvoicePayment,
  createInvoice,
  invoiceCompatKey,
  invoiceOrderSnapshot,
  invoicePayPath,
  invoiceRecord,
  invoiceSharePath,
  updateInvoiceContact,
} from '../src/lib/invoices'
import { legacyGatewayResult } from '../src/lib/woo-legacy-notices'
import { RESPONSE_FIELDS } from '../src/modules/oceanpayment/protocol'
import { storeInvoiceEndpoint } from '../src/lib/store-invoice-http'
import { invoiceAction } from '../src/lib/invoice-actions'
import { invoiceHistory, invoiceStaffDetail, listInvoiceReport } from '../src/lib/invoice-reporting'
import { payRoute } from '../src/lib/catalog-cli/pay'
import { requireCliStaffAuth } from '../src/lib/catalog-cli/auth'
import { getCliPayInvoiceRow, listCliPayInvoices } from '../src/lib/catalog-cli/pay-query'
import { crmWebsiteInvoice } from '../src/lib/woocommerce-crm-invoice'
import { WooRepository } from '../src/lib/woocommerce-repository'
import { WooMobileOrders } from '../src/compat/woo-mobile/orders'
import { wooMobileStats } from '../src/compat/woo-mobile/analytics'
import { readOrderNotes } from '../src/compat/woo-mobile/order-notes'
import { orderSearchPredicate } from '../src/compat/woo-mobile/order-search'
import { resolveWooInvoice } from '../src/lib/woo-invoice-links'
import { InvoiceAdapter } from '../src/modules/unified-payment/adapters/invoice'
import { UnifiedPaymentCore } from '../src/modules/unified-payment/core'
import type { Observation, Psp } from '../src/modules/unified-payment/types'
import { fundsSchema } from '../src/modules/payment-shared/schema'
import { database, sha256 } from '../src/modules/payment-shared/security'
import { accountDatabase } from '../src/modules/customer-account/database'
import { assertPaymentCurrent, paymentLinks } from '../src/modules/customer-account/order-payment-links'
import { reconcilePaidNotificationsWorker } from '../src/lib/paid-notifications'
import { GET as getAnomalies } from '../src/api/admin/payment-reconciliation/anomalies/route'
import { GET as getCapabilities } from '../src/api/store/payments/capabilities/route'
import { runMigrations } from '../src/shared/db-migrate'
import { iamConfig } from '../src/modules/staff-iam/config'
import { cliBearer } from '../src/modules/staff-iam/cli'
import { randomToken, seal as sealIam } from '../src/modules/staff-iam/sessions'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { installFastifyCoprocess } from '../src/server/core/coprocess'
import {
  createRouteMatcher,
  FASTIFY_COPROCESS_ROUTES,
  STEP3B_FASTIFY_ROUTES,
} from '../src/server/core/routes-manifest'
import { SELF_SERVE_PDF_ERROR } from '../src/shared/contracts'

const MIGRATIONS_DIR = resolve(__dirname, '../src/db/migrations')
const SRC_ROOT = resolve(__dirname, '../src')
const TEST_ENV = 'test'
const TEST_ORIGIN = 'https://testmedusa.365d4u.com'
const TEST_SECRET = 'step3b-secret-key-0123456789abcdef0123456789abcdef'

interface PgCluster {
  url: string
  stop: () => void
}

function startIsolatedPg17(): PgCluster {
  const dir = mkdtempSync(join(tmpdir(), 'step3b-pg17-'))
  const dataDir = join(dir, 'data')
  const sockDir = join(dir, 'sock')
  execFileSync('mkdir', ['-p', sockDir])
  const port = 25000 + Math.floor(Math.random() * 15000)
  execFileSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], {
    stdio: 'pipe',
  })
  execFileSync(
    'pg_ctl',
    ['-D', dataDir, '-l', join(dir, 'pg.log'), '-o', `-p ${port} -k ${sockDir} -h 127.0.0.1 -F`, 'start'],
    { stdio: 'pipe' },
  )
  execFileSync('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', 'step3b_main'], { stdio: 'pipe' })
  return {
    url: `postgres://postgres@127.0.0.1:${port}/step3b_main`,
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
    CREATE SEQUENCE IF NOT EXISTS public.order_display_id_seq START WITH 220000 INCREMENT BY 1;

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
      unit_price numeric,
      created_at timestamptz NOT NULL DEFAULT now(),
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
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.order_transaction (
      id text PRIMARY KEY,
      order_id text NOT NULL,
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
    CREATE TABLE public.order_cart (order_id text, cart_id text, deleted_at timestamptz);
    CREATE TABLE public.cart (id text PRIMARY KEY, email text, customer_id text, completed_at timestamptz, deleted_at timestamptz);
    CREATE TABLE public.d4u_storefront_checkout_attempt (
      id text PRIMARY KEY, cart_id text, payment_session_id text, payment_collection_id text,
      customer_id text, order_id text, state text, recovery_status text, failure_code text,
      amount_major text, currency_code text, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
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
      detail_json jsonb NOT NULL DEFAULT '{"payment_basis":"links"}'::jsonb,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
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
      promoted_at timestamptz, version bigint NOT NULL DEFAULT 1,
      created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.product_variant (
      id text PRIMARY KEY,
      product_id text,
      sku text,
      variant_rank integer DEFAULT 0,
      deleted_at timestamptz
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
      amount_cents bigint, currency_code text DEFAULT 'usd', status text, completed_at timestamptz,
      metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_shipping_fee_bill (
      id text PRIMARY KEY, paid_payment_card_id text, provider_payment_id text, provider text, customer_id text,
      paid_total_cents bigint, currency_code text DEFAULT 'usd', status text, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_order_action (
      id text PRIMARY KEY,
      business_env text NOT NULL,
      order_id text NOT NULL,
      actor_type text NOT NULL,
      actor_id text NOT NULL,
      request_key text NOT NULL,
      request_hash text NOT NULL,
      action text NOT NULL,
      previous_version integer NOT NULL DEFAULT 1,
      state text NOT NULL,
      result jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.d4u_notification_cursor (
      business_env text NOT NULL,
      job text NOT NULL,
      last_at timestamptz,
      last_id text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (business_env, job)
    );
    CREATE TABLE public.d4u_notification_review (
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

    -- Staff IAM & audit tables for real Fastify HTTP tests
    CREATE TABLE public.d4u_staff_directory_state (
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      revision text NOT NULL,
      directory_fresh boolean NOT NULL DEFAULT true,
      snapshot_at timestamptz DEFAULT now(),
      last_synced_at timestamptz,
      last_trusted_at timestamptz,
      next_sync_at timestamptz,
      manual_sync_after timestamptz,
      failures integer NOT NULL DEFAULT 0,
      last_error text,
      PRIMARY KEY (upstream_provider, upstream_app_id)
    );
    CREATE TABLE public.d4u_staff_directory_department (
      id text NOT NULL,
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      name text NOT NULL,
      parent_id text,
      direct_member_count integer NOT NULL DEFAULT 0,
      total_member_count integer NOT NULL DEFAULT 0,
      PRIMARY KEY (upstream_provider, upstream_app_id, id)
    );
    CREATE TABLE public.d4u_staff_directory_employee (
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      open_id text NOT NULL,
      name text NOT NULL,
      email text,
      avatar_url text,
      listed boolean NOT NULL DEFAULT true,
      departed boolean NOT NULL DEFAULT false,
      memberships_known boolean NOT NULL DEFAULT true,
      PRIMARY KEY (upstream_provider, upstream_app_id, open_id)
    );
    CREATE TABLE public.d4u_staff_directory_membership (
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      open_id text NOT NULL,
      department_id text NOT NULL,
      PRIMARY KEY (upstream_provider, upstream_app_id, open_id, department_id)
    );
    CREATE TABLE public.d4u_staff_role (
      id text PRIMARY KEY,
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.d4u_staff_role_permission (
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      role_id text NOT NULL,
      permission_code text NOT NULL,
      PRIMARY KEY (upstream_provider, upstream_app_id, role_id, permission_code)
    );
    CREATE TABLE public.d4u_staff_role_subject (
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      role_id text NOT NULL,
      subject_type text NOT NULL,
      subject_id text NOT NULL,
      PRIMARY KEY (upstream_provider, upstream_app_id, role_id, subject_type, subject_id)
    );
    CREATE TABLE public.d4u_staff_direct_grant (
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      open_id text NOT NULL,
      is_super_admin boolean NOT NULL DEFAULT false,
      permissions text[] NOT NULL DEFAULT ARRAY[]::text[],
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (upstream_provider, upstream_app_id, open_id)
    );
    CREATE TABLE public.d4u_staff_iam_binding (
      id text PRIMARY KEY,
      issuer text NOT NULL,
      subject text NOT NULL,
      user_id text NOT NULL,
      upstream_provider text NOT NULL,
      upstream_app_id text NOT NULL,
      upstream_subject text NOT NULL,
      display_name text,
      avatar_url text,
      email text,
      permission_version int NOT NULL DEFAULT 1,
      status text NOT NULL DEFAULT 'active',
      revoked_at timestamptz,
      last_login_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.d4u_staff_iam_session (
      id text PRIMARY KEY,
      session_token_hash text NOT NULL UNIQUE,
      issuer text NOT NULL,
      subject text NOT NULL,
      iam_session_id text NOT NULL,
      client_id text NOT NULL,
      user_id text NOT NULL,
      access_token_enc text NOT NULL,
      refresh_token_enc text,
      scopes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      applications jsonb NOT NULL DEFAULT '[]'::jsonb,
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      revoked_reason text,
      last_seen_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.d4u_staff_iam_revoked_session (
      issuer text NOT NULL,
      iam_session_id text NOT NULL,
      source text NOT NULL DEFAULT 'logout',
      revoked_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (issuer, iam_session_id)
    );
    CREATE TABLE public.d4u_staff_audit_log (
      id text PRIMARY KEY,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      request_id text,
      actor_id text,
      actor_name text,
      source_channel text,
      http_method text,
      route_path text,
      action text,
      resource_id text,
      status_code integer,
      outcome text,
      duration_ms integer,
      client_ip text,
      user_agent text,
      summary_json jsonb
    );
  `)

  // Official production payment-shared schema (d4u_payment_gateway_evidence, d4u_payment_target_claim, etc.)
  for (const ddl of fundsSchema) {
    await pool.query(ddl)
  }

  // Official Step 3A migration (0 new migrations in Step 3B!)
  await runMigrations(pool, { dir: MIGRATIONS_DIR })
}

function makeFakePsp(): {
  psp: Psp
  setNextInspect: (obs: Observation) => void
} {
  let nextInspect: Observation | null = null
  const psp: Psp = {
    async channels() {
      return ['paypal', 'ocean_card', 'applepay_hosted', 'klarna', 'afterpay']
    },
    async config() {
      return { version: 1, environmentSnapshot: { env: 'test' } }
    },
    async start(intent) {
      if (intent.channel === 'paypal') {
        return {
          session: { id: 'PP_ORD_' + intent.id.slice(-8), provider: 'paypal_ppcp' } as any,
          action: {
            type: 'redirect_url',
            url: 'https://paypal.example/approve/' + intent.id.slice(-8),
            provider_order_id: 'PP_ORD_' + intent.id.slice(-8),
          } as any,
        }
      }
      return {
        session: {
          id: intent.gateway_order_no ?? intent.intent_no,
          provider: intent.provider_id,
          order_number: intent.gateway_order_no ?? intent.intent_no,
        } as any,
        action: {
          type: 'redirect_url',
          url: 'https://ocean.example.test/pay/' + (intent.gateway_order_no ?? intent.intent_no),
          provider_order_id: intent.gateway_order_no ?? intent.intent_no,
        } as any,
      }
    },
    async inspect(intent, opts) {
      if (opts.beforeCapture) await opts.beforeCapture()
      if (nextInspect) return nextInspect
      return {
        kind: 'captured',
        capture: {
          provider_payment_id: 'CAP_' + intent.intent_no.slice(-10),
          captured_amount_cents: Number(intent.amount_cents),
          currency_code: intent.currency_code,
          payment_method: intent.channel === 'paypal' ? 'paypal' : 'ocean_card',
          captured_at: new Date().toISOString(),
        },
      }
    },
  }
  return {
    psp,
    setNextInspect: obs => {
      nextInspect = obs
    },
  }
}

const SAMPLE_CONTACT = {
  email: 'payer-step3b@example.com',
  shipping_address: {
    first_name: 'Alice',
    last_name: 'Buyer',
    address_1: '100 Market St',
    address_2: '',
    city: 'San Francisco',
    province: 'CA',
    postal_code: '94105',
    country_code: 'us',
    phone: '+13105552345',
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
    phone: '+13105552345',
  },
}

/**
 * Helper to insert a legacy Medusa `"order"` invoice directly (simulating what
 * `createOrderWorkflow` + `createOrderPaymentCollectionWorkflow` write when write=off).
 */
async function seedLegacyMedusaInvoice(
  pool: Pool,
  opts: {
    displayId: number
    amount: number
    actor: string
    requestKey: string
    fingerprint: string
    email?: string
    note?: string
    paid?: boolean
    items?: Array<{ title: string; quantity: number; unit_price: number }>
  },
) {
  const orderId = 'order_legacy_' + opts.displayId
  const pcId = 'pay_col_legacy_' + opts.displayId
  const token = randomBytes(32).toString('hex')
  const items = opts.items ?? [{ title: 'Legacy Custom Pendant', quantity: 1, unit_price: opts.amount }]
  await pool.query(
    `INSERT INTO public."order" (id, display_id, status, email, currency_code, metadata)
     VALUES ($1, $2, 'pending', $3, 'usd', $4::jsonb)`,
    [
      orderId,
      opts.displayId,
      opts.email ?? '',
      JSON.stringify({
        is_invoice: true,
        invoice_request_key: opts.requestKey,
        invoice_fingerprint: opts.fingerprint,
        invoice_created_by: opts.actor,
      }),
    ],
  )
  await pool.query(
    `INSERT INTO public.order_summary (id, order_id, version, totals)
     VALUES ($1, $2, 1, $3::jsonb)`,
    ['os_' + orderId, orderId, JSON.stringify({ current_order_total: opts.amount, original_order_total: opts.amount })],
  )
  for (let i = 0; i < items.length; i++) {
    const liId = `oli_${opts.displayId}_${i}`
    await pool.query(
      `INSERT INTO public.order_line_item (id, title, unit_price) VALUES ($1, $2, $3)`,
      [liId, items[i].title, items[i].unit_price],
    )
    await pool.query(
      `INSERT INTO public.order_item (id, order_id, item_id, version, quantity, unit_price)
       VALUES ($1, $2, $3, 1, $4, $5)`,
      [`oi_${opts.displayId}_${i}`, orderId, liId, items[i].quantity, items[i].unit_price],
    )
  }
  await pool.query(
    `INSERT INTO public.payment_collection (id, amount, authorized_amount, captured_amount, refunded_amount, currency_code, status)
     VALUES ($1, $2, $3, $3, 0, 'usd', $4)`,
    [pcId, opts.amount, opts.paid ? opts.amount : 0, opts.paid ? 'completed' : 'not_paid'],
  )
  await pool.query(
    `INSERT INTO public.order_payment_collection (order_id, payment_collection_id) VALUES ($1, $2)`,
    [orderId, pcId],
  )
  if (opts.paid) {
    const payId = 'pay_legacy_' + opts.displayId
    await pool.query(
      `INSERT INTO public.payment (id, payment_collection_id, provider_id, amount, currency_code, data, captured_at)
       VALUES ($1, $2, 'pp_paypal_paypal', $3, 'usd', $4::jsonb, now())`,
      [payId, pcId, opts.amount, JSON.stringify({ capture_id: 'CAP_LEG_' + opts.displayId })],
    )
    await pool.query(
      `INSERT INTO public.capture (id, payment_id, amount) VALUES ($1, $2, $3)`,
      ['cap_legacy_' + opts.displayId, payId, opts.amount],
    )
  }
  const payload = {
    order_id: orderId,
    target_order_id: null,
    owner_id: null,
    display_id: opts.displayId,
    token,
    payment_collection_id: pcId,
    amount: opts.amount,
    currency_code: 'usd',
    created_by: opts.actor,
    note: opts.note ?? '',
    customer_note: opts.note ?? '',
    email: opts.email ?? '',
    invoice_email_recipient: opts.email ?? '',
    invoice_email_enabled: false,
    items,
    created_at: new Date().toISOString(),
  }
  await pool.query(
    `INSERT INTO public.d4u_content_record (id, key, payload) VALUES ($1, $2, $3::jsonb)`,
    ['invoice_' + randomUUID(), 'invoice:' + opts.displayId, JSON.stringify(payload)],
  )
  await pool.query(
    `INSERT INTO public.d4u_invoice_audit (invoice_number, source, operation, actor, after_value, event_key)
     VALUES ($1, 'order', 'INSERT', $2, $3::jsonb, $4)`,
    [String(opts.displayId), opts.actor, JSON.stringify({ id: orderId, status: 'pending' }), 'legacy-init:' + orderId],
  )
  return { orderId, pcId, token, displayId: opts.displayId }
}

/**
 * Build a minimal fake Medusa container whose `createOrderWorkflow` / `Modules.LOCKING`
 * track calls so tests can assert 0 Medusa calls when `d4u_invoice` write is active,
 * and verify fallback when write is OFF.
 */
function makeTrackingLegacyScope(pool: Pool) {
  let legacyCreateCalls = 0
  let lockingCalls = 0
  let postLocallyCalls = 0
  const locks = new Map<string, Promise<void>>()
  const scope: any = {
    resolve(name: string) {
      if (name === Modules.LOCKING) {
        return {
          execute: async (key: string, fn: () => Promise<any>) => {
            lockingCalls++
            const prev = locks.get(key) ?? Promise.resolve()
            let release!: () => void
            const next = new Promise<void>(r => { release = r })
            const chain = prev.then(() => next)
            locks.set(key, chain)
            await prev
            try {
              return await fn()
            } finally {
              release()
              if (locks.get(key) === chain) locks.delete(key)
            }
          },
        }
      }
      if (name === 'logger') {
        return { warn: (m: any) => console.warn('[logger.warn]', m), error: (m: any) => console.error('[logger.error]', m), info: () => {} }
      }
      if (name === Modules.PAYMENT) {
        return {
          createPaymentSession: async () => {
            postLocallyCalls++
            throw new Error('postLocally MUST NOT run for d4u_invoice!')
          },
        }
      }
      if (name === 'query') {
        return {
          graph: async () => {
            throw new Error('query.graph MUST NOT be needed on full PG17 schema!')
          },
        }
      }
      throw new Error(`Unexpected scope.resolve(${String(name)})`)
    },
    getCounts() {
      return { legacyCreateCalls, lockingCalls, postLocallyCalls }
    },
    incLegacyCreate() {
      legacyCreateCalls++
    },
  }
  return { scope, pool }
}

test('Step 3B phased invoice write cutover, 5 entrypoints, T-12 rollback & 7 Fastify routes on real PG17', async t => {
  const cluster = startIsolatedPg17()
  const prevEnv: Record<string, string | undefined> = {}
  const setEnv = (entries: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(entries)) {
      if (!(k in prevEnv)) prevEnv[k] = process.env[k]
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }

  setEnv({
    DATABASE_URL: cluster.url,
    BUSINESS_ENVIRONMENT: TEST_ENV,
    STOREFRONT_URL: TEST_ORIGIN,
    COOKIE_SECRET: TEST_SECRET,
    JWT_SECRET: TEST_SECRET,
    INVOICE_EMAIL_ENABLED: 'true',
    PAID_NOTIFICATIONS_ENABLED: 'true',
    PAID_NOTIFICATIONS_START_AT: '2026-01-01T00:00:00.000Z',
    CUSTOMER_PAID_EMAIL_START_AT: '2026-01-01T00:00:00.000Z',
    PAID_ORDER_PROJECTION_ENABLED: 'true',
    UNIFIED_PAYMENT_INVOICE_ENABLED: 'true',
    OCEAN_ENABLED: 'true',
    OCEAN_LIMIT_ENABLED: 'false',
    PAYPAL_ENABLED: 'true',
    WOO_COMPAT_CREATE_ENABLED: 'true',
    WOO_CRM_WORKER_IPS: '192.0.2.50',
    WOO_INVOICE_LINKS_ENABLED: 'true',
    STAFF_IAM_ENABLED: 'true',
    STAFF_ACCESS_ENABLED: 'true',
    STAFF_CONSOLE_ORIGIN: 'https://console.365d4u.test',
    STAFF_IAM_UPSTREAM_APP_ID: 'app-step3b',
    IAM_ISSUER: 'https://iam.365d4u.test',
    IAM_CLIENT_ID: 'client-step3b',
    IAM_CLIENT_SECRET: randomToken(),
    IAM_SCOPES: 'openid profile',
    IAM_RESOURCE: 'https://api.365d4u.test/resource',
    IAM_INTERNAL_RESOURCE: 'https://api.365d4u.test/internal',
    IAM_REDIRECT_URI: 'https://api.365d4u.test/auth/staff/iam/callback',
    STAFF_IAM_TOKEN_ENCRYPTION_KEY: randomToken(),
    D4U_INVOICE_WRITE_MODE: undefined,
    D4U_INVOICE_WRITE_CHANNELS: undefined,
  })

  const pool = new Pool({ connectionString: cluster.url })
  t.after(async () => {
    resetGracefulShutdownForTests()
    await closeSharedPools()
    await database(cluster.url).end().catch(() => {})
    await pool.end().catch(() => {})
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    cluster.stop()
  })

  await seedSchema(pool)

  // Seed real IAM staff directory & sessions once for both CLI (Test 4) and Fastify (Test 9)
  const cfg = iamConfig()
  const superSid = randomToken()
  const limitedSid = randomToken()
  const cliSid = randomToken()
  await pool.query(`
    INSERT INTO public."user" (id, email) VALUES
      ('user_3b_super', 'super3b@365d4u.test'),
      ('user_3b_limited', 'limited3b@365d4u.test'),
      ('cli_user_3b', 'cli@365d4u.test');
    INSERT INTO public.d4u_staff_directory_state (upstream_provider, upstream_app_id, revision, directory_fresh, last_synced_at, last_trusted_at)
    VALUES ('feishu', 'app-step3b', 'rev-3b', true, now(), now());
    INSERT INTO public.d4u_staff_directory_department (id, upstream_provider, upstream_app_id, name, direct_member_count, total_member_count)
    VALUES ('dept_3b', 'feishu', 'app-step3b', 'Finance', 3, 3);
    INSERT INTO public.d4u_staff_directory_employee (upstream_provider, upstream_app_id, open_id, name, listed, departed, memberships_known) VALUES
      ('feishu', 'app-step3b', 'open_3b_super', 'Super Finance', true, false, true),
      ('feishu', 'app-step3b', 'open_3b_limited', 'Reviews Only', true, false, true),
      ('feishu', 'app-step3b', 'ou_cli_3b', 'CLI Operator', true, false, true);
    INSERT INTO public.d4u_staff_directory_membership (upstream_provider, upstream_app_id, open_id, department_id) VALUES
      ('feishu', 'app-step3b', 'open_3b_super', 'dept_3b'),
      ('feishu', 'app-step3b', 'open_3b_limited', 'dept_3b'),
      ('feishu', 'app-step3b', 'ou_cli_3b', 'dept_3b');
    INSERT INTO public.d4u_staff_direct_grant (upstream_provider, upstream_app_id, open_id, is_super_admin, permissions) VALUES
      ('feishu', 'app-step3b', 'open_3b_super', true, ARRAY[]::text[]),
      ('feishu', 'app-step3b', 'open_3b_limited', false, ARRAY['reviews']::text[]),
      ('feishu', 'app-step3b', 'ou_cli_3b', false, ARRAY['pay-cli']::text[]);
  `)
  await pool.query(
    `INSERT INTO public.d4u_staff_iam_binding (id, issuer, subject, user_id, upstream_provider, upstream_app_id, upstream_subject, display_name) VALUES
       ('bind_3b_super', $1, 'sub_3b_super', 'user_3b_super', 'feishu', 'app-step3b', 'open_3b_super', 'Super Finance'),
       ('bind_3b_limited', $1, 'sub_3b_limited', 'user_3b_limited', 'feishu', 'app-step3b', 'open_3b_limited', 'Reviews Only'),
       ('bind_3b_cli', $1, 'sub_3b_cli', 'cli_user_3b', 'feishu', 'app-step3b', 'ou_cli_3b', 'CLI Operator')`,
    [cfg.issuer],
  )
  await pool.query(
    `INSERT INTO public.d4u_staff_iam_session (
       id, session_token_hash, issuer, subject, iam_session_id, client_id, user_id, access_token_enc, scopes_json, expires_at
     ) VALUES
       ('sess_3b_super', $1, $2, 'sub_3b_super', 'iam_3b_super', $3, 'user_3b_super', $4, '[]'::jsonb, now() + interval '1 hour'),
       ('sess_3b_limited', $5, $2, 'sub_3b_limited', 'iam_3b_limited', $3, 'user_3b_limited', $6, '[]'::jsonb, now() + interval '1 hour'),
       ('sess_3b_cli', $7, $2, 'sub_3b_cli', 'iam_3b_cli', $3, 'cli_user_3b', $8, '[]'::jsonb, now() + interval '1 hour')`,
    [
      sha256(superSid),
      cfg.issuer,
      cfg.clientId,
      sealIam(cfg.key, 'session:sess_3b_super', 'user_3b_super'),
      sha256(limitedSid),
      sealIam(cfg.key, 'session:sess_3b_limited', 'user_3b_limited'),
      sha256(cliSid),
      sealIam(cfg.key, 'session:sess_3b_cli', 'cli_user_3b'),
    ],
  )

  // Seed customer & unified target order ORD_STEP3B_1 ($150 product total)
  await pool.query(`
    INSERT INTO public.customer (id, email, first_name, last_name, has_account)
    VALUES ('cus_3b_1', 'vip3b@example.com', 'Alice', 'Buyer', true);
    INSERT INTO public.d4u_customer_profile (customer_no, status) VALUES ('CUS3B001', 'active');
    INSERT INTO public.d4u_customer_identity (id, customer_no, medusa_customer_id, email_normalized)
    VALUES ('cid_3b_1', 'CUS3B001', 'cus_3b_1', 'vip3b@example.com');
    INSERT INTO public.d4u_order (
      id, order_no, origin, status, customer_no, currency_code, minor_digits,
      product_total_cents, shipping_fee_cents, grand_total_cents, total_paid_cents, paid_ratio_bps, payment_state
    ) VALUES (
      'ORD_STEP3B_1', 'CD20270101001', 'custom_native', 'active', 'CUS3B001', 'usd', 2,
      15000, 0, 15000, 0, 0, 'unpaid'
    );
  `)

  // ---------------------------------------------------------------------------
  // 1. Static architecture boundaries + default write mode OFF & channel gating
  // ---------------------------------------------------------------------------
  await t.test('1. Static guards, default write mode OFF, and deterministic channel gating', async () => {
    for (const rel of [
      'lib/invoice-pg.ts',
      'server/admin/invoices.ts',
      'server/admin/payment-bills.ts',
    ]) {
      const src = readFileSync(join(SRC_ROOT, rel), 'utf8')
      assert.doesNotMatch(src, /['"]@medusajs\//, `${rel} must have 0 @medusajs/* imports`)
      assert.doesNotMatch(src, /new\s+(?:pg\.)?Pool\s*\(/, `${rel} must not construct new Pool()`)
    }
    assert.equal(STEP3B_FASTIFY_ROUTES.length, 7)
    const allEndpoints = FASTIFY_COPROCESS_ROUTES.flatMap(r => r.methods.map(m => `${m} ${r.pattern}`))
    assert.equal(allEndpoints.length, 321)

    // Strict default OFF
    assert.equal(invoiceWriteMode({}), 'off')
    assert.equal(invoiceWriteMode({ D4U_INVOICE_WRITE_MODE: '' }), 'off')
    assert.equal(invoiceWriteMode({ D4U_INVOICE_WRITE_MODE: 'true' }), 'off')
    assert.equal(invoiceWriteMode({ D4U_INVOICE_WRITE_MODE: 'on' }), 'off')
    for (const ch of ['admin', 'cli', 'crm', 'woo_mobile', 'woo_bill'] as const) {
      assert.equal(shouldWriteD4uInvoice(ch, {}), false)
      assert.equal(shouldWriteD4uInvoice(ch, { D4U_INVOICE_WRITE_MODE: 'bogus' }), false)
    }

    // Channel whitelist: case-insensitive, trimmed, unknown values ignored
    const chEnv = { D4U_INVOICE_WRITE_MODE: 'channels', D4U_INVOICE_WRITE_CHANNELS: ' Admin , CLI , bogus_x , ' }
    assert.deepEqual([...invoiceWriteChannels(chEnv)].sort(), ['admin', 'cli'])
    assert.equal(shouldWriteD4uInvoice('admin', chEnv), true)
    assert.equal(shouldWriteD4uInvoice('cli', chEnv), true)
    assert.equal(shouldWriteD4uInvoice('crm', chEnv), false)
    assert.equal(shouldWriteD4uInvoice('woo_mobile', chEnv), false)
    assert.equal(shouldWriteD4uInvoice('woo_bill', chEnv), false)

    // All mode
    const allEnv = { D4U_INVOICE_WRITE_MODE: 'ALL' }
    for (const ch of ['admin', 'cli', 'crm', 'woo_mobile', 'woo_bill'] as const) {
      assert.equal(shouldWriteD4uInvoice(ch, allEnv), true)
    }

    // Deterministic channel & origin mapping
    assert.equal(resolveInvoiceWriteChannel('api:woo-bill'), 'woo_bill')
    assert.equal(resolveInvoiceWriteChannel('staff_1', { legacy: { display_id: 100001, token: 'a'.repeat(64) } }), 'woo_bill')
    assert.equal(resolveInvoiceWriteChannel('api:woocommerce-compat'), 'crm')
    assert.equal(resolveInvoiceWriteChannel('staff_1', { metadata: { woo_mobile_staff_id: 'staff_1' } }), 'woo_mobile')
    assert.equal(resolveInvoiceWriteChannel('staff_1', { writeChannel: 'cli' }), 'cli')
    assert.equal(resolveInvoiceWriteChannel('staff_1', { writeChannel: 'admin' }), 'admin')
    assert.equal(resolveInvoiceWriteChannel('staff_1'), 'admin')

    assert.equal(originForInvoiceWriteChannel('woo_bill'), 'woo_migrated')
    assert.equal(originForInvoiceWriteChannel('crm'), 'crm')
    assert.equal(originForInvoiceWriteChannel('woo_mobile'), 'woo_mobile')
    assert.equal(originForInvoiceWriteChannel('cli'), 'manual')
    assert.equal(originForInvoiceWriteChannel('admin'), 'manual')

    // With default write=OFF, createInvoice does NOT write to d4u_invoice
    const beforeCount = Number((await pool.query('SELECT count(*) FROM public.d4u_invoice')).rows[0].count)
    assert.equal(beforeCount, 0)
  })

  // ---------------------------------------------------------------------------
  // 2. Cross-table idempotency & shared sequence across off -> on -> off -> on
  // ---------------------------------------------------------------------------
  await t.test('2. Cross-table idempotency & shared order_display_id_seq across off -> on -> off -> on', async () => {
    const { scope } = makeTrackingLegacyScope(pool)
    const actor = 'user_toggle_1'
    const reqA = randomUUID()
    const inputA = { items: [{ title: 'Toggle A', quantity: 1, unit_price: '45.00' }], email: 'a@example.com', note: 'A' }
    const validatedA = {
      items: [{ title: 'Toggle A', quantity: 1, unit_price: 45, requires_shipping: false, metadata: { invoice_item: true } }],
      email: 'a@example.com',
      note: 'A',
      amount: 45,
      currency_code: 'usd',
    }
    const keyA = sha256(actor + ':' + reqA)
    const fpA = sha256(JSON.stringify(validatedA))

    // (a) Simulate legacy invoice created while write=OFF (consuming order_display_id_seq)
    const seqA = Number((await pool.query("SELECT nextval('public.order_display_id_seq') AS id")).rows[0].id)
    await seedLegacyMedusaInvoice(pool, {
      displayId: seqA,
      amount: 45,
      actor,
      requestKey: keyA,
      fingerprint: fpA,
      email: 'a@example.com',
      note: 'A',
      items: [{ title: 'Toggle A', quantity: 1, unit_price: 45 }],
    })

    // (b) Flip write mode ON (channels=admin) and replay reqA -> MUST return existing legacy A, 0 d4u_invoice created!
    setEnv({ D4U_INVOICE_WRITE_MODE: 'channels', D4U_INVOICE_WRITE_CHANNELS: 'admin' })
    const replayedA = await createInvoice(scope, inputA, actor, reqA, { writeChannel: 'admin', suppressEmail: true })
    assert.equal(replayedA.display_id, seqA)
    assert.equal(replayedA.id, 'order_legacy_' + seqA)
    assert.equal(Number((await pool.query('SELECT count(*) FROM public.d4u_invoice')).rows[0].count), 0)

    // Different payload with reqA while ON -> MUST throw idempotency conflict
    await assert.rejects(
      () => createInvoice(scope, { ...inputA, note: 'TAMPERED' }, actor, reqA, { writeChannel: 'admin', suppressEmail: true }),
      /This request ID was already used for a different invoice\./,
    )

    // (c) Create brand-new invoice B while ON -> writes to d4u_invoice, 0 new "order", monotonic display_id > seqA!
    const reqB = randomUUID()
    const inputB = { items: [{ title: 'Toggle B', quantity: 2, unit_price: '25.50' }], email: 'b@example.com', note: 'B' }
    const createdB = await createInvoice(scope, inputB, actor, reqB, { writeChannel: 'admin', suppressEmail: true })
    assert.ok(String(createdB.id).startsWith('inv_'))
    assert.ok(createdB.display_id > seqA)
    assert.equal(createdB.amount, 51)
    assert.ok(scope.getCounts().lockingCalls >= 1, 'createInvoice(scope) must share Modules.LOCKING across old & new branches')
    const pgRowB = await findD4uInvoiceById(pool, createdB.id)
    assert.ok(pgRowB)
    assert.equal(pgRowB.amount_cents, 5100)
    assert.equal(pgRowB.items.length, 1)
    assert.equal(pgRowB.items[0].unit_price_cents, 2550)
    assert.equal(pgRowB.items[0].line_total_cents, 5100)
    const auditB = await pool.query(
      `SELECT operation, source, event_key FROM public.d4u_invoice_audit WHERE invoice_number = $1`,
      [String(createdB.display_id)],
    )
    assert.equal(auditB.rows.length, 1)
    assert.equal(auditB.rows[0].operation, 'CREATE')
    assert.equal(auditB.rows[0].source, 'd4u_invoice')

    // (d) Flip write mode OFF and replay reqB -> reverse cross-table guard MUST replay d4u_invoice B without touching "order"!
    setEnv({ D4U_INVOICE_WRITE_MODE: 'off', D4U_INVOICE_WRITE_CHANNELS: '' })
    const ordersBeforeOffReplay = Number((await pool.query('SELECT count(*) FROM public."order"')).rows[0].count)
    const replayedB = await createInvoice(scope, inputB, actor, reqB, { writeChannel: 'admin', suppressEmail: true })
    assert.equal(replayedB.id, createdB.id)
    assert.equal(replayedB.display_id, createdB.display_id)
    assert.equal(Number((await pool.query('SELECT count(*) FROM public."order"')).rows[0].count), ordersBeforeOffReplay)

    // Different payload with reqB while OFF -> MUST throw idempotency conflict
    await assert.rejects(
      () => createInvoice(scope, { ...inputB, note: 'DIFFERENT' }, actor, reqB, { writeChannel: 'admin', suppressEmail: true }),
      /This request ID was already used for a different invoice\./,
    )

    // (e) Flip write mode back ON -> create invoice C -> monotonic display_id > createdB.display_id, 0 collision
    setEnv({ D4U_INVOICE_WRITE_MODE: 'all' })
    const createdC = await createInvoice(scope, { items: [{ title: 'Toggle C', quantity: 1, unit_price: '10.00' }] }, actor, randomUUID(), {
      writeChannel: 'admin',
      suppressEmail: true,
    })
    assert.ok(String(createdC.id).startsWith('inv_'))
    assert.ok(createdC.display_id > createdB.display_id)
  })

  // ---------------------------------------------------------------------------
  // 3. Entrypoint 1: Admin create -> contact edit (in-flight owner_email freeze) -> policy -> /pay & /payit -> fulfill -> notifications & 0 anomalies
  // ---------------------------------------------------------------------------
  await t.test('3. Entrypoint 1 (Admin): create, contact/policy, /pay & /payit, atomic fulfill, order link, notifications & 0 anomalies', async () => {
    setEnv({ D4U_INVOICE_WRITE_MODE: 'channels', D4U_INVOICE_WRITE_CHANNELS: 'admin' })
    const { scope } = makeTrackingLegacyScope(pool)
    const { psp, setNextInspect } = makeFakePsp()
    const published: string[] = []
    const core = new UnifiedPaymentCore({
      pool,
      secret: TEST_SECRET,
      gateway: psp,
      adapter: () => new InvoiceAdapter(scope, pool),
      publish: async intent => {
        published.push(intent.id)
      },
    })

    const reqId = randomUUID()
    const created = await createInvoice(
      scope,
      {
        items: [{ title: 'Diamond Ring Balance', quantity: 1, unit_price: '150.00' }],
        email: '',
        note: 'Initial admin note',
        target_order_id: 'ORD_STEP3B_1',
      },
      'staff_admin_1',
      reqId,
      { writeChannel: 'admin' },
    )
    assert.ok(String(created.id).startsWith('inv_'))
    assert.equal(created.target_order_id, 'ORD_STEP3B_1')
    assert.equal(created.no_ocean_limit, false)

    // Toggle no_ocean_limit via pure PG
    const rec0 = await invoiceRecord(String(created.display_id))
    await accountDatabase(pool).run(w => w.transaction(tx =>
      updateD4uInvoicePaymentPolicyPg(tx, rec0, true, 'staff_admin_1'),
    ))
    const afterPolicy = await invoiceStaffDetail(null, String(created.display_id))
    assert.equal(afterPolicy.invoice.no_ocean_limit, true)

    // Resolve via /payit legacy_invoice path & start Oceanpayment intent (awaiting_customer)
    const compatKey = invoiceCompatKey(rec0.token)
    const resolvedPayit = await core.resolve({
      version: 1,
      target: { kind: 'legacy_invoice', number: String(created.display_id), key: compatKey },
    })
    assert.equal(resolvedPayit.display_ref, String(created.display_id))
    assert.equal(resolvedPayit.amount_cents, 15000)

    const attempt = await core.create(
      {
        version: 1,
        target: { kind: 'invoice', token: created.payment_path.slice('/pay/'.length) },
        channel: 'ocean_card',
        platform: 'web',
        amount_cents: 15000,
        currency_code: 'usd',
        target_revision: resolvedPayit.target_revision,
        contact: SAMPLE_CONTACT,
      },
      'idem-admin-pay-1',
    )
    assert.equal(attempt.status, 'awaiting_customer')

    // Staff edits recipient email & note while intent is in-flight -> freezes metadata_json.owner_email=''
    const rec1 = await invoiceRecord(String(created.display_id))
    const updatedContact = await updateInvoiceContact(
      scope,
      rec1,
      { email: 'added-inflight@example.com', note: 'Updated note', contact_version: rec1.contact_version },
      'staff_admin_1',
    )
    assert.equal(updatedContact.invoice.invoice_email, 'added-inflight@example.com')

    // Webhook arrives -> atomic single-tx fulfill (0 postLocally!)
    setNextInspect({
      kind: 'captured',
      capture: {
        provider_payment_id: 'OCN_ADMIN_3B_1',
        captured_amount_cents: 15000,
        currency_code: 'usd',
        payment_method: 'Credit Card',
        captured_at: new Date().toISOString(),
      },
    })
    const { rows: [intentRow] } = await pool.query(
      `SELECT intent_no, gateway_order_no FROM d4u_payment_intent WHERE id = $1`,
      [attempt.ref],
    )
    const settled = await core.handleOceanWebhook({
      provider: 'ocean_card',
      body: {
        order_number: intentRow.gateway_order_no ?? intentRow.intent_no,
        payment_id: 'OCN_ADMIN_3B_1',
        payment_status: '1',
      },
    } as any)
    if (settled.status !== 'settled') {
      const dbg = (await pool.query('SELECT status, last_recovery_error, failure_code FROM d4u_payment_intent WHERE id=$1', [attempt.ref])).rows[0]
      assert.fail(`Expected settled, got ${JSON.stringify(dbg)}`)
    }
    assert.equal(settled.status, 'settled')
    assert.equal(scope.getCounts().postLocallyCalls, 0)
    assert.ok(published.includes(settled.ref))

    // Verify d4u_invoice + d4u_order_payment_link + d4u_order.total_paid_cents + assertPaymentCurrent
    const finalInv = await findD4uInvoiceById(pool, created.id)
    assert.equal(finalInv?.status, 'paid')
    assert.equal(finalInv?.captured_cents, 15000)
    assert.equal(finalInv?.payer_email, SAMPLE_CONTACT.email)
    const ordRow = (await pool.query('SELECT total_paid_cents FROM public.d4u_order WHERE id=$1', ['ORD_STEP3B_1'])).rows[0]
    assert.equal(Number(ordRow.total_paid_cents), 15000)
    const links = await paymentLinks(pool, { order: 'ORD_STEP3B_1' })
    assert.equal(links.length, 1)
    assert.equal(links[0].invoice_ref, String(created.display_id))
    assert.equal(links[0].delta_cents, '15000')
    await assert.doesNotReject(() => assertPaymentCurrent(pool, 'ORD_STEP3B_1', '15000'))

    // Reconcile paid notifications (simulates worker 69): woo-order-paid-proof-v1 + order_paid + customer email
    await reconcilePaidNotificationsWorker(pool, { warn: () => {} })
    const notifRows = (
      await pool.query(
        `SELECT key, payload->>'channel' AS channel,
                payload->'payload'->'crm_payment_evidence'->>'schema' AS queue_schema,
                payload->>'queue' AS queue_name
           FROM public.d4u_content_record
          WHERE key LIKE 'paid-notification:%' AND payload->>'order_id' = $1 AND deleted_at IS NULL`,
        [created.id],
      )
    ).rows
    const channels = new Set(notifRows.map(r => r.channel))
    assert.ok(channels.has('email'), 'Expected internal paid email notification')
    assert.ok(channels.has('customer_email'), 'Expected customer paid PDF email notification')
    assert.ok(channels.has('queue'), 'Expected CRM/order_paid queue notification')
    const queueRow = notifRows.find(r => r.channel === 'queue')
    assert.equal(queueRow.queue_schema, 'woo-order-paid-proof-v1')
    assert.equal(queueRow.queue_name, 'order_paid_test')

    // Anomalies endpoint: 0 false positives for settled d4u_invoice
    let anomalyStatus = 200
    let anomalyBody: any
    await getAnomalies(
      {
        query: {},
        auth_context: { actor_type: 'user', actor_id: 'user_3b_super' },
        staff_grant: { enabled: true, super_admin: true, pages: [], permissions: [] },
      } as any,
      {
        setHeader: () => {},
        status: (code: number) => {
          anomalyStatus = code
          return { json: (b: any) => { anomalyBody = b } }
        },
        json: (b: any) => { anomalyBody = b },
      } as any,
    )
    assert.equal(anomalyStatus, 200)
    assert.equal(
      anomalyBody.anomalies.filter((a: any) => a.target_ref === created.id).length,
      0,
      'Settled d4u_invoice must produce 0 reconciliation anomalies',
    )

    // Void an unpaid admin d4u_invoice cleanly
    const toVoid = await createInvoice(
      scope,
      { items: [{ title: 'Voidable Admin Item', quantity: 1, unit_price: '33.00' }], email: 'void@example.com' },
      'staff_admin_1',
      randomUUID(),
      { writeChannel: 'admin' },
    )
    const voided = await invoiceAction(scope, String(toVoid.display_id), 'staff_admin_1', 'void')
    assert.equal(voided.invoice.status, 'canceled')
    const voidedPg = await findD4uInvoiceById(pool, toVoid.id)
    assert.equal(voidedPg?.status, 'canceled')
  })

  // ---------------------------------------------------------------------------
  // 4. Entrypoint 2: d4u pay CLI full lifecycle (create/dry_run/confirm/short, list, get, link, resend, void)
  // ---------------------------------------------------------------------------
  await t.test('4. Entrypoint 2 (d4u pay CLI): full subcommand lifecycle on d4u_invoice', async () => {
    setEnv({ D4U_INVOICE_WRITE_MODE: 'channels', D4U_INVOICE_WRITE_CHANNELS: 'cli' })
    const { scope } = makeTrackingLegacyScope(pool)
    const cliUserId = 'cli_user_3b'
    const bearer = cliBearer(cfg, cliSid)
    let issuedShortTarget = ''
    let issuedShortEntityRef = ''
    const callCli = async (
      action: 'create' | 'list' | 'get' | 'link' | 'resend' | 'void',
      opts: { method?: string; body?: any; query?: any; params?: any; headers?: Record<string, string> } = {},
    ) => {
      const headers: Record<string, string> = {
        authorization: 'Bearer ' + bearer,
        'x-d4u-cli-version': '9.9.9',
        ...Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
      }
      const req: any = {
        method: opts.method ?? (action === 'list' || action === 'get' ? 'GET' : 'POST'),
        originalUrl: '/admin/catalog-cli/pay/invoices',
        path: '/admin/catalog-cli/pay/invoices',
        headers,
        body: opts.body,
        query: opts.query ?? {},
        params: opts.params ?? {},
        scope,
        get: (h: string) => headers[h.toLowerCase()],
        socket: { remoteAddress: '127.0.0.1' },
      }
      const res: any = {
        statusCode: 200,
        body: null as any,
        status(code: number) { this.statusCode = code; return this },
        json(payload: any) { this.body = payload; return this },
        setHeader() {},
      }
      let authed = false
      await requireCliStaffAuth(req, res, () => { authed = true })
      assert.equal(authed, true, `CLI auth failed: ${res.statusCode} ${JSON.stringify(res.body)}`)
      const handler = payRoute(action, {
        auditDb: pool,
        shortLink: {
          auditDb: pool,
          createShortLink: async (input: any) => {
            issuedShortTarget = String(input?.target_url ?? '')
            issuedShortEntityRef = String(input?.entity_ref ?? '')
            return {
              short_url: 'https://365d4u.com/s/p/cli3btest',
              code: 'cli3btest',
              namespace: 'pay',
              expires_at: '2028-02-01T00:00:00.000Z',
            } as any
          },
          listShortLinks: async () => ({
            links: [{
              code: 'cli3btest',
              namespace: 'pay',
              entity_type: 'invoice',
              entity_ref: issuedShortEntityRef,
              target_url: issuedShortTarget,
              short_url: 'https://365d4u.com/s/p/cli3btest',
              status: 'active',
              revoked_at: null,
              expires_at: '2028-02-01T00:00:00.000Z',
            }],
            count: 1,
            limit: 20,
            offset: 0,
          }) as any,
        },
      })
      await handler(req, res)
      return res
    }

    // dry_run
    const dry = await callCli('create', {
      body: { items: [{ title: 'CLI Ring', unit_price: '120.00', quantity: 1 }], email: 'cli-buyer@example.com', dry_run: true },
    })
    assert.equal(dry.statusCode, 200)
    assert.equal(dry.body.ok, true)
    assert.equal(dry.body.data.dry_run, true)

    // > $2,000 requires confirmation
    const bigKey = randomUUID()
    const bigBlocked = await callCli('create', {
      headers: { 'idempotency-key': bigKey },
      body: { items: [{ title: 'High Custom Piece', unit_price: '2500.00', quantity: 1 }], email: 'vip@example.com' },
    })
    assert.equal(bigBlocked.statusCode, 409)
    assert.equal(bigBlocked.body.code, 'CONFIRM_REQUIRED')

    const ordersBefore = Number((await pool.query('SELECT count(*) FROM public."order"')).rows[0].count)
    // Confirmed create with short: true -> lands in d4u_invoice, 0 new "order" rows!
    const created = await callCli('create', {
      headers: { 'idempotency-key': bigKey },
      body: {
        items: [{ title: 'High Custom Piece', unit_price: '2500.00', quantity: 1 }],
        email: 'vip@example.com',
        note: 'CLI note',
        confirmed: true,
        short: true,
      },
    })
    assert.equal(created.statusCode, 201)
    assert.equal(created.body.ok, true)
    assert.equal(created.body.data.gross_cents, 250000)
    assert.equal(created.body.data.short_url, 'https://365d4u.com/s/p/cli3btest')
    assert.match(created.body.data.payment_url, /^https:\/\/testmedusa\.365d4u\.com\/pay\/inv_/)
    assert.equal(Number((await pool.query('SELECT count(*) FROM public."order"')).rows[0].count), ordersBefore)

    const invNo = created.body.data.invoice_number as string
    const pgInv = await findD4uInvoiceByDisplayId(pool, invNo)
    assert.ok(pgInv)
    assert.equal(pgInv.origin, 'manual')
    assert.equal(pgInv.created_by, cliUserId)
    assert.equal(pgInv.amount_cents, 250000)

    // list
    const listed = await callCli('list', { query: { q: invNo } })
    assert.equal(listed.statusCode, 200)
    assert.equal(listed.body.data.total, 1)
    assert.equal(listed.body.data.rows[0].bill_no, 'INV-' + invNo)

    // get
    const got = await callCli('get', { params: { number: 'INV-' + invNo } })
    assert.equal(got.statusCode, 200)
    assert.equal(got.body.data.bill_no, 'INV-' + invNo)
    assert.equal(got.body.data.can_resend, true)
    assert.equal(got.body.data.can_void, true)

    // link
    const linked = await callCli('link', { params: { number: invNo }, body: { short: false } })
    assert.equal(linked.statusCode, 200)
    assert.equal(linked.body.data.payment_url, created.body.data.payment_url)

    // resend (with Idempotency-Key + replay)
    const resendKey = randomUUID()
    const resent = await callCli('resend', {
      params: { number: invNo },
      headers: { 'idempotency-key': resendKey },
      body: {},
    })
    assert.equal(resent.statusCode, 202)
    assert.equal(resent.body.data.queued, true)

    // void (unconfirmed -> 409, confirmed -> 200 canceled)
    const voidBlocked = await callCli('void', { params: { number: invNo }, body: { confirmed: false } })
    assert.equal(voidBlocked.statusCode, 409)
    assert.equal(voidBlocked.body.code, 'CONFIRM_REQUIRED')

    const voided = await callCli('void', { params: { number: invNo }, body: { confirmed: true } })
    assert.equal(voided.statusCode, 200)
    assert.equal(voided.body.data.status, 'canceled')
    assert.equal(voided.body.data.payment_url, null)
    assert.equal((await findD4uInvoiceByDisplayId(pool, invNo))?.status, 'canceled')
  })

  // ---------------------------------------------------------------------------
  // 5. Entrypoint 3: CRM auto_create_order ("19.99" -> 1999 cents) & get_order_status (unpaid / 80000 / paid)
  // ---------------------------------------------------------------------------
  await t.test('5. Entrypoint 3 (CRM): auto_create_order exact 1999 cents & get_order_status across unpaid / 80000 / paid', async () => {
    setEnv({ D4U_INVOICE_WRITE_MODE: 'channels', D4U_INVOICE_WRITE_CHANNELS: 'crm' })
    const { scope } = makeTrackingLegacyScope(pool)
    const repo = new WooRepository(scope, pool)
    const handler = crmWebsiteInvoice({
      createInvoice,
      invoiceRecord,
      repository: () => repo,
    })

    const ordersBefore = Number((await pool.query('SELECT count(*) FROM public."order"')).rows[0].count)
    const crmKey = 'payment-request:crm_3b_1999'
    let statusCode = 0
    let body: any = null
    await handler(
      {
        scope,
        socket: { remoteAddress: '127.0.0.1' },
        headers: { 'x-forwarded-for': '192.0.2.50', 'idempotency-key': crmKey },
        body: {
          name: 'CRM Custom Engraving',
          amount: '19.99',
          crm_id: '9007199254740993',
          request_id: crmKey,
          note: 'CRM note',
          currency: 'USD',
        },
      } as any,
      {
        setHeader: () => {},
        status: (code: number) => {
          statusCode = code
          return { json: (b: any) => { body = b } }
        },
      } as any,
    )
    assert.equal(statusCode, 200)
    assert.equal(body.success, true)
    assert.equal(body.source, 'CRM')
    assert.match(body.payment_url, /^https:\/\/testmedusa\.365d4u\.com\/payit\/\d+\/wc_order_[A-Za-z0-9]{13}$/)
    assert.equal(Number((await pool.query('SELECT count(*) FROM public."order"')).rows[0].count), ordersBefore)

    const orderIdStr = String(body.order_id)
    const crmInv = await findD4uInvoiceByDisplayId(pool, orderIdStr)
    assert.ok(crmInv)
    assert.equal(crmInv.origin, 'crm')
    assert.equal(crmInv.crm_ref, '9007199254740993')
    assert.equal(crmInv.amount_cents, 1999, '"19.99" must store exact 1999 cents with 0 float loss')

    // Also verify urlencoded-style string body (all string fields)
    const urlencodedKey = 'payment-request:crm_3b_form'
    const formParams = Object.fromEntries(
      new URLSearchParams('name=CRM+Form+Bill&amount=19.99&crm_id=8800123&request_id=payment-request%3Acrm_3b_form&note=Form+note'),
    )
    let formCode = 0
    let formBody: any = null
    await handler(
      {
        scope,
        socket: { remoteAddress: '127.0.0.1' },
        headers: { 'x-forwarded-for': '192.0.2.50', 'idempotency-key': urlencodedKey },
        body: formParams,
      } as any,
      {
        setHeader: () => {},
        status: (code: number) => {
          formCode = code
          return { json: (b: any) => { formBody = b } }
        },
      } as any,
    )
    assert.equal(formCode, 200)
    assert.equal((await findD4uInvoiceByDisplayId(pool, String(formBody.order_id)))?.amount_cents, 1999)

    // State 1: unpaid
    const stUnpaid = await repo.status([orderIdStr])
    assert.deepEqual(stUnpaid[orderIdStr], { status: 'pending', source_type: 'CRM', exists: true })

    // State 2: Klarna 80000 awaiting_clearing -> Woo status='paid'
    const { psp, setNextInspect } = makeFakePsp()
    const core = new UnifiedPaymentCore({
      pool,
      secret: TEST_SECRET,
      gateway: psp,
      adapter: () => new InvoiceAdapter(scope, pool),
      publish: async () => {},
    })
    const resolved = await core.resolve({
      version: 1,
      target: { kind: 'invoice', token: invoicePayPath(crmInv).slice('/pay/'.length) },
    })
    const klarnaAttempt = await core.create(
      {
        version: 1,
        target: { kind: 'invoice', token: invoicePayPath(crmInv).slice('/pay/'.length) },
        channel: 'klarna',
        platform: 'web',
        amount_cents: 1999,
        currency_code: 'usd',
        target_revision: resolved.target_revision,
        contact: SAMPLE_CONTACT,
      },
      'idem-crm-klarna-1',
    )
    setNextInspect({
      kind: 'pending',
      trade: 'OCN_KLARNA_CRM_1',
    })
    await core.confirm({
      version: 1,
      intent_id: klarnaAttempt.ref,
      return_token: klarnaAttempt.return_token!,
      platform: 'web',
    })
    const st80000 = await repo.status([orderIdStr])
    assert.deepEqual(st80000[orderIdStr], { status: 'paid', source_type: 'CRM', exists: true })

    // State 3: Klarna 80000 settles to captured -> paid
    setNextInspect({
      kind: 'captured',
      capture: {
        provider_payment_id: 'OCN_KLARNA_CRM_1',
        captured_amount_cents: 1999,
        currency_code: 'usd',
        payment_method: 'Klarna',
        captured_at: new Date().toISOString(),
      },
    })
    const { rows: [kRow] } = await pool.query(
      `SELECT intent_no, gateway_order_no FROM d4u_payment_intent WHERE id = $1`,
      [klarnaAttempt.ref],
    )
    await core.handleOceanWebhook({
      provider: 'klarna',
      body: {
        order_number: kRow.gateway_order_no ?? kRow.intent_no,
        payment_id: 'OCN_KLARNA_CRM_1',
        payment_status: '1',
      },
    } as any)
    const stPaid = await repo.status([orderIdStr])
    assert.deepEqual(stPaid[orderIdStr], { status: 'paid', source_type: 'CRM', exists: true })
    assert.equal((await findD4uInvoiceByDisplayId(pool, orderIdStr))?.status, 'paid')
  })

  // ---------------------------------------------------------------------------
  // 6. Entrypoint 4: Woo Mobile App (draft -> edit -> discard -> issue d4u_invoice -> list/search/notes/stats)
  // ---------------------------------------------------------------------------
  await t.test('6. Entrypoint 4 (Woo Mobile App): draft lifecycle, d4u_invoice issuance, search, notes & analytics', async () => {
    setEnv({ D4U_INVOICE_WRITE_MODE: 'channels', D4U_INVOICE_WRITE_CHANNELS: 'woo_mobile' })
    const { scope } = makeTrackingLegacyScope(pool)
    const repo = new WooRepository(scope, pool)
    const mobile = new WooMobileOrders(
      scope,
      pool,
      createInvoice,
      (number, actor) => repo.detail(number, actor),
    )

    const staffActor = 'staff_mobile_3b'
    const draftPayload = {
      status: 'auto-draft',
      currency: 'USD',
      fee_lines: [{ id: 0, name: 'Mobile Bracelet Fee', tax_status: 'taxable', tax_class: '', total: '64.25' }],
      customer_id: 0,
      line_items: [],
      shipping_lines: [],
      coupon_lines: [],
      meta_data: [{ id: 0, key: '_wc_order_attribution_source_type', value: 'mobile_app' }],
    }

    // Create & discard a throwaway draft
    const discardable = await mobile.create(staffActor, draftPayload, 'mob-discard-1')
    assert.equal(discardable.payment_url, null)
    const discarded = await mobile.discard(staffActor, String(discardable.id))
    assert.equal(discarded.id, discardable.id)

    // Create, edit, then submit to pending -> writes d4u_invoice (0 "order" writes!)
    const ordersBefore = Number((await pool.query('SELECT count(*) FROM public."order"')).rows[0].count)
    const draft = await mobile.create(staffActor, draftPayload, 'mob-issue-1')
    const edited = await mobile.update(staffActor, String(draft.id), {
      customer_note: 'Mobile gift note',
      billing: { email: 'mobile-buyer@example.com' },
      fee_lines: [
        { id: 1, name: 'Mobile Bracelet Fee', tax_status: 'taxable', tax_class: '', total: '64.25' },
        { id: 0, name: 'Gift Box', tax_status: 'none', tax_class: '', total: '5.75' },
      ],
    })
    assert.equal(edited.total, '70.00')

    const submitBody = {
      status: 'pending',
      customer_note: 'Mobile gift note',
      billing: { email: 'mobile-buyer@example.com' },
      fee_lines: [
        { id: 1, name: 'Mobile Bracelet Fee', tax_status: 'taxable', tax_class: '', total: '64.25' },
        { id: 2, name: 'Gift Box', tax_status: 'none', tax_class: '', total: '5.75' },
      ],
    }
    const issued = await mobile.update(staffActor, String(draft.id), submitBody)
    assert.equal(issued.total, '70.00')
    assert.equal(issued.currency_symbol, '$')
    assert.equal(issued.fee_lines.length, 2)
    assert.match(issued.payment_url, /^https:\/\/testmedusa\.365d4u\.com\/payit\/\d+\/wc_order_[A-Za-z0-9]{13}$/)
    assert.equal(Number((await pool.query('SELECT count(*) FROM public."order"')).rows[0].count), ordersBefore)

    // Idempotent replay of submit returns identical issued order
    const replayed = await mobile.update(staffActor, String(draft.id), submitBody)
    assert.equal(replayed.id, issued.id)

    const mobInv = await findD4uInvoiceByDisplayId(pool, String(issued.id))
    assert.ok(mobInv)
    assert.equal(mobInv.origin, 'woo_mobile')
    assert.equal(mobInv.woo_mobile_staff_id, staffActor)
    assert.equal(mobInv.woo_mobile_draft_id, String(draft.id))
    assert.equal(mobInv.amount_cents, 7000)

    // List + search + notes
    const searchRes = await repo.list(
      { status: 'any', after: null, before: null, page: 1, per_page: 20, order: 'desc', orderby: 'date' },
      staffActor,
      { term: 'Mobile Bracelet', predicate: orderSearchPredicate },
    )
    assert.equal(searchRes.total, 1)
    assert.equal(searchRes.orders[0].id, issued.id)

    const notes = await readOrderNotes(pool, String(issued.id), staffActor)
    assert.ok(notes.some(n => n.note.includes('Mobile gift note')))

    // Settle mobile invoice & verify wooMobileStats reflects it
    const { psp, setNextInspect } = makeFakePsp()
    const core = new UnifiedPaymentCore({
      pool,
      secret: TEST_SECRET,
      gateway: psp,
      adapter: () => new InvoiceAdapter(scope, pool),
      publish: async () => {},
    })
    const resolved = await core.resolve({
      version: 1,
      target: { kind: 'invoice', token: invoicePayPath(mobInv).slice('/pay/'.length) },
    })
    const attempt = await core.create(
      {
        version: 1,
        target: { kind: 'invoice', token: invoicePayPath(mobInv).slice('/pay/'.length) },
        channel: 'paypal',
        platform: 'web',
        amount_cents: 7000,
        currency_code: 'usd',
        target_revision: resolved.target_revision,
        contact: SAMPLE_CONTACT,
      },
      'idem-mob-pp-1',
    )
    setNextInspect({
      kind: 'captured',
      capture: {
        provider_payment_id: 'PP_CAP_MOB_1',
        captured_amount_cents: 7000,
        currency_code: 'usd',
        payment_method: 'paypal',
        captured_at: new Date().toISOString(),
      },
    })
    await core.confirm({
      version: 1,
      intent_id: attempt.ref,
      return_token: attempt.return_token!,
      platform: 'web',
    })

    const stats = await wooMobileStats({ date_type: 'date_paid', interval: 'day', _fields: 'totals' }, staffActor)
    assert.equal(stats.totals.orders_count, 1)
    assert.equal(stats.totals.total_sales, 70)
  })

  // ---------------------------------------------------------------------------
  // 7. Entrypoint 5: Woo Bill 1xxxxx lazy promotion to d4u_invoice
  // ---------------------------------------------------------------------------
  await t.test('7. Entrypoint 5 (Woo Bill 1xxxxx): lazy promotion into d4u_invoice, /payit & collision safety', async () => {
    setEnv({ D4U_INVOICE_WRITE_MODE: 'channels', D4U_INVOICE_WRITE_CHANNELS: 'woo_bill' })
    const { scope } = makeTrackingLegacyScope(pool)
    const wooNum = '105432'
    const wooToken = randomBytes(32).toString('hex')
    const wooLegacyKey = 'wc_order_AbCdEfGhIj123'
    await pool.query(
      `INSERT INTO public.d4u_woo_payment_link (order_number, key_hash, token, amount)
       VALUES ($1::bigint, $2, $3, 88.50)`,
      [wooNum, sha256(wooNum + ':' + wooLegacyKey), wooToken],
    )
    await pool.query(
      `INSERT INTO public.d4u_content_record (id, key, payload)
       VALUES ($1, $2, $3::jsonb)`,
      [
        'woo_bill_' + wooNum,
        'order:' + wooNum,
        JSON.stringify({
          id: Number(wooNum),
          type: 'shop_order',
          status: 'wc-pending',
          currency: 'USD',
          total_amount: '88.50',
          customer_note: 'Legacy woo bill note',
          date_created_gmt: '2026-10-01 10:00:00',
          date_updated_gmt: '2026-10-01 10:00:00',
          items: [{ type: 'fee', name: 'Vintage Pendant Balance' }],
          meta_data: [{ key: '_crm', value: 'crm_woo_105432' }],
        }),
      ],
    )

    // Preview does NOT allocate d4u_invoice
    const preview = await resolveWooInvoice(scope, wooNum, wooLegacyKey, 'unified-view')
    assert.ok(preview?.view)
    assert.equal(preview?.record, undefined)
    assert.equal(await findD4uInvoiceByDisplayId(pool, wooNum), null)

    // Payment action lazily promotes into d4u_invoice (0 "order" writes!)
    const ordersBefore = Number((await pool.query('SELECT count(*) FROM public."order"')).rows[0].count)
    const promoted = await resolveWooInvoice(scope, wooNum, wooLegacyKey, 'payment')
    assert.ok(promoted?.record)
    assert.ok(String(promoted.record.order_id).startsWith('inv_'))
    assert.equal(Number((await pool.query('SELECT count(*) FROM public."order"')).rows[0].count), ordersBefore)

    const pgWoo = await findD4uInvoiceByDisplayId(pool, wooNum)
    assert.ok(pgWoo)
    assert.equal(pgWoo.origin, 'woo_migrated')
    assert.equal(pgWoo.woo_bill_number, wooNum)
    assert.equal(pgWoo.amount_cents, 8850)
    assert.equal(pgWoo.token, wooToken)
    assert.equal(pgWoo.crm_ref, 'crm_woo_105432')

    // Archive order:105432 now points medusa_invoice_id to inv_...
    const archive = (await pool.query("SELECT payload FROM public.d4u_content_record WHERE key='order:105432'")).rows[0].payload
    assert.equal(archive.medusa_invoice_id, pgWoo.id)

    // Repeated call re-reads existing d4u_invoice without duplicate creation or collision
    const promotedAgain = await resolveWooInvoice(scope, wooNum, wooLegacyKey, 'payment')
    assert.equal(promotedAgain?.record?.order_id, pgWoo.id)

    // End-to-end payment through InvoiceAdapter (legacy_invoice /payit/105432/...)
    const { psp, setNextInspect } = makeFakePsp()
    const core = new UnifiedPaymentCore({
      pool,
      secret: TEST_SECRET,
      gateway: psp,
      adapter: () => new InvoiceAdapter(scope, pool),
      publish: async () => {},
    })
    const resolved = await core.resolve({
      version: 1,
      target: { kind: 'legacy_invoice', number: wooNum, key: wooLegacyKey },
    })
    assert.equal(resolved.display_ref, wooNum)
    assert.equal(resolved.amount_cents, 8850)
    const attempt = await core.create(
      {
        version: 1,
        target: { kind: 'legacy_invoice', number: wooNum, key: wooLegacyKey },
        channel: 'paypal',
        platform: 'web',
        amount_cents: 8850,
        currency_code: 'usd',
        target_revision: resolved.target_revision,
        contact: SAMPLE_CONTACT,
      },
      'idem-woo-105432',
    )
    setNextInspect({
      kind: 'captured',
      capture: {
        provider_payment_id: 'PP_WOO_105432',
        captured_amount_cents: 8850,
        currency_code: 'usd',
        payment_method: 'paypal',
        captured_at: new Date().toISOString(),
      },
    })
    const settled = await core.confirm({
      version: 1,
      intent_id: attempt.ref,
      return_token: attempt.return_token!,
      platform: 'web',
    })
    if (settled.status !== 'settled') {
      const dbg = (await pool.query('SELECT status, last_recovery_error, failure_code FROM d4u_payment_intent WHERE id=$1', [attempt.ref])).rows[0]
      assert.fail(`Expected settled, got ${JSON.stringify(dbg)}`)
    }
    assert.equal(settled.status, 'settled')
    assert.equal((await findD4uInvoiceByDisplayId(pool, wooNum))?.status, 'paid')
  })

  // ---------------------------------------------------------------------------
  // 8. Ultimate Rollback Drill (Carbon T-12): write=all -> create unopened + in-flight -> flip write=off
  // ---------------------------------------------------------------------------
  await t.test('8. Carbon T-12 rollback drill: flip D4U_INVOICE_WRITE_MODE=all -> off, existing d4u_invoice 100% live & payable', async () => {
    setEnv({ D4U_INVOICE_WRITE_MODE: 'all', UNIFIED_PAYMENT_INVOICE_ENABLED: 'true' })
    const { scope } = makeTrackingLegacyScope(pool)
    const { psp, setNextInspect } = makeFakePsp()
    const core = new UnifiedPaymentCore({
      pool,
      secret: TEST_SECRET,
      gateway: psp,
      adapter: () => new InvoiceAdapter(scope, pool),
      publish: async () => {},
    })

    // Create 2 d4u_invoice bills while ON
    const unopened = await createInvoice(
      scope,
      { items: [{ title: 'T12 Unopened Bill', quantity: 1, unit_price: '42.00' }], email: 't12-unopened@example.com' },
      'cli_t12_actor',
      randomUUID(),
      { writeChannel: 'cli' },
    )
    const inflight = await createInvoice(
      scope,
      { items: [{ title: 'T12 In-Flight Bill', quantity: 1, unit_price: '99.00' }], email: 't12-inflight@example.com' },
      'api:woocommerce-compat',
      randomUUID(),
      { writeChannel: 'crm', metadata: { woo_compat: true, is_crm_order: 1, _crm: 'crm_t12_99' }, suppressEmail: true },
    )
    assert.ok(String(unopened.id).startsWith('inv_'))
    assert.ok(String(inflight.id).startsWith('inv_'))

    // Start in-flight Oceanpayment attempt BEFORE rollback
    const inflightToken = inflight.payment_path.slice('/pay/'.length)
    const qInflight = await core.resolve({ version: 1, target: { kind: 'invoice', token: inflightToken } })
    const inflightAttempt = await core.create(
      {
        version: 1,
        target: { kind: 'invoice', token: inflightToken },
        channel: 'ocean_card',
        platform: 'web',
        amount_cents: 9900,
        currency_code: 'usd',
        target_revision: qInflight.target_revision,
        contact: SAMPLE_CONTACT,
      },
      'idem-t12-inflight',
    )
    assert.equal(inflightAttempt.status, 'awaiting_customer')

    // *** EMERGENCY ROLLBACK: flip D4U_INVOICE_WRITE_MODE=off & UNIFIED_PAYMENT_INVOICE_ENABLED=false ***
    setEnv({ D4U_INVOICE_WRITE_MODE: 'off', UNIFIED_PAYMENT_INVOICE_ENABLED: 'false' })
    assert.equal(shouldWriteD4uInvoice('admin'), false)
    assert.equal(shouldWriteD4uInvoice('crm'), false)

    // Capabilities still force unified flow for both d4u_invoice bills even when global flag is false
    for (const num of [unopened.display_id, inflight.display_id]) {
      let capBody: any
      await getCapabilities(
        { query: { number: String(num) } } as any,
        { setHeader: () => {}, json: (b: any) => { capBody = b } } as any,
      )
      assert.equal(capBody.invoice, true)
      assert.equal(capBody.force_invoice, true)
    }

    // (a) Unopened d4u_invoice can STILL be opened (/pay & /payit), paid, and settled after rollback!
    const unopenedRec = await invoiceRecord(String(unopened.display_id))
    const qUnopened = await core.resolve({
      version: 1,
      target: { kind: 'legacy_invoice', number: String(unopened.display_id), key: invoiceCompatKey(unopenedRec.token) },
    })
    const aUnopened = await core.create(
      {
        version: 1,
        target: { kind: 'invoice', token: unopened.payment_path.slice('/pay/'.length) },
        channel: 'paypal',
        platform: 'web',
        amount_cents: 4200,
        currency_code: 'usd',
        target_revision: qUnopened.target_revision,
        contact: SAMPLE_CONTACT,
      },
      'idem-t12-unopened-after-rb',
    )
    setNextInspect({
      kind: 'captured',
      capture: {
        provider_payment_id: 'PP_T12_UNOPENED',
        captured_amount_cents: 4200,
        currency_code: 'usd',
        payment_method: 'paypal',
        captured_at: new Date().toISOString(),
      },
    })
    const sUnopened = await core.confirm({
      version: 1,
      intent_id: aUnopened.ref,
      return_token: aUnopened.return_token!,
      platform: 'web',
    })
    assert.equal(sUnopened.status, 'settled')

    // (b) In-flight d4u_invoice webhook settles cleanly after rollback!
    setNextInspect({
      kind: 'captured',
      capture: {
        provider_payment_id: 'OCN_T12_INFLIGHT',
        captured_amount_cents: 9900,
        currency_code: 'usd',
        payment_method: 'Credit Card',
        captured_at: new Date().toISOString(),
      },
    })
    const { rows: [t12Row] } = await pool.query(
      `SELECT intent_no, gateway_order_no FROM d4u_payment_intent WHERE id = $1`,
      [inflightAttempt.ref],
    )
    const sInflight = await core.handleOceanWebhook({
      provider: 'ocean_card',
      body: {
        order_number: t12Row.gateway_order_no ?? t12Row.intent_no,
        payment_id: 'OCN_T12_INFLIGHT',
        payment_status: '1',
      },
    } as any)
    assert.equal(sInflight.status, 'settled')

    // (c) Notifications, CRM get_order_status, CLI & payment-bills all reflect both settled bills post-rollback
    await reconcilePaidNotificationsWorker(pool, { warn: () => {} })
    const repo = new WooRepository(scope, pool)
    const crmStatus = await repo.status([String(inflight.display_id)])
    assert.deepEqual(crmStatus[String(inflight.display_id)], {
      status: 'processing',
      source_type: 'CRM',
      exists: true,
    })
    const cliRow = await getCliPayInvoiceRow('cli_t12_actor', String(unopened.display_id))
    assert.ok(cliRow)
    assert.equal(cliRow.status, 'paid')

    // (d) New createInvoice attempt after rollback routes to legacy path (enters Modules.LOCKING, NOT d4u_invoice)
    const d4uCountBeforeNew = Number((await pool.query('SELECT count(*) FROM public.d4u_invoice')).rows[0].count)
    const lockingBefore = scope.getCounts().lockingCalls
    await assert.rejects(
      // Our mock scope has no createOrderWorkflow container -> proves it entered legacy path after Modules.LOCKING
      () => createInvoice(scope, { items: [{ title: 'Post-RB Legacy', quantity: 1, unit_price: '12.00' }] }, 'staff_rb', randomUUID(), {
        writeChannel: 'admin',
      }),
    )
    assert.equal(scope.getCounts().lockingCalls, lockingBefore + 1, 'Post-rollback new creation must enter legacy path')
    assert.equal(Number((await pool.query('SELECT count(*) FROM public.d4u_invoice')).rows[0].count), d4uCountBeforeNew)
  })

  // ---------------------------------------------------------------------------
  // 9. Fastify 7 Migrated Admin Invoice & Payment-Bills Routes Real HTTP Test
  // ---------------------------------------------------------------------------
  await t.test('9. Real http.Server Fastify coprocess: 7 pure-PG admin invoice/payment-bills routes, RBAC, PDF Buffer & 5 retained Express write routes', async t2 => {
    resetGracefulShutdownForTests()
    await closeSharedPools()

    setEnv({
      FASTIFY_COPROCESS_ENABLED: 'true',
      ADMIN_CORS: 'https://admin.365d4u.test',
      CRM_INTEGRATION_ENABLED: 'true',
      CRM_INTEGRATION_SECRET: 'crm-secret-step3b',
    })

    // Seed a paid legacy invoice too so we verify mixed old+new on all 7 Fastify endpoints!
    const legacyPaidNum = Number((await pool.query("SELECT nextval('public.order_display_id_seq') AS id")).rows[0].id)
    await seedLegacyMedusaInvoice(pool, {
      displayId: legacyPaidNum,
      amount: 77.5,
      actor: 'user_3b_super',
      requestKey: sha256('legacy-paid:' + legacyPaidNum),
      fingerprint: sha256('legacy-paid-fp:' + legacyPaidNum),
      email: 'legacy-paid@example.com',
      note: 'Legacy paid note',
      paid: true,
    })

    // Pick one of our settled d4u_invoice display_ids
    const d4uSample = (await pool.query(`SELECT display_id::text AS num FROM public.d4u_invoice WHERE status='paid' LIMIT 1`)).rows[0].num as string

    t2.mock.method(auditQueue, 'add', () => {})

    const fastifyHits: string[] = []
    const installed = installFastifyCoprocess({
      force: true,
      once: true,
      registerShutdown: false,
      onHandled: info => fastifyHits.push(`${info.method} ${info.route}`),
    })
    assert.ok(installed)
    t2.after(async () => {
      await installed.close()
    })

    const expressApp = express()
    expressApp.use((req, res) => {
      res.setHeader('x-express-passthrough', 'true')
      res.status(200).json({ handled_by: 'express', method: req.method, path: req.originalUrl })
    })
    const rawServer = http.createServer((req, res) => expressApp(req, res))
    const server = GracefulShutdownServer.create(rawServer.listen(0, '127.0.0.1'))
    await once(rawServer, 'listening')
    t2.after(async () => {
      await server.shutdown(500).catch(() => {})
    })
    await installed.coprocess.prepare()

    const base = `http://127.0.0.1:${(rawServer.address() as AddressInfo).port}`
    const superCookie = `d4u_staff_iam_sid=${superSid}`
    const limitedCookie = `d4u_staff_iam_sid=${limitedSid}`

    // Auth & RBAC enforcement: 401 unauthenticated, 403 limited staff, 403 CRM key
    for (const path of ['/admin/invoices', '/admin/payment-bills']) {
      assert.equal((await fetch(`${base}${path}`)).status, 401, `Unauth ${path} must 401`)
      assert.equal(
        (await fetch(`${base}${path}`, { headers: { cookie: limitedCookie } })).status,
        403,
        `Limited staff ${path} must 403`,
      )
      const crmRes = await fetch(`${base}${path}`, { headers: { 'x-d4u-integration-key': 'crm-secret-step3b' } })
      assert.equal(crmRes.status, 403)
      assert.equal(((await crmRes.json()) as any).code, 'CRM_SCOPE_FORBIDDEN')
    }

    // 1. GET /admin/invoices (mixed new d4u_invoice + legacy Medusa invoice, 0 req.scope)
    const invListRes = await fetch(`${base}/admin/invoices?limit=50`, { headers: { cookie: superCookie } })
    const invListRaw = await invListRes.text()
    assert.equal(invListRes.status, 200, `GET /admin/invoices failed: ${invListRes.status} ${invListRaw}`)
    assert.equal(invListRes.headers.get('x-express-passthrough'), null)
    assert.equal(invListRes.headers.get('cache-control'), 'private, no-store')
    const invList = JSON.parse(invListRaw) as any
    const invNums = new Set(invList.invoices.map((i: any) => String(i.display_id)))
    assert.ok(invNums.has(d4uSample), 'Fastify GET /admin/invoices must include d4u_invoice')
    assert.ok(invNums.has(String(legacyPaidNum)), 'Fastify GET /admin/invoices must include legacy Medusa invoice')

    // 2. GET /admin/invoices/:number for BOTH d4u_invoice AND legacy Medusa invoice
    for (const num of [d4uSample, String(legacyPaidNum)]) {
      const detailRes = await fetch(`${base}/admin/invoices/${num}`, { headers: { cookie: superCookie } })
      assert.equal(detailRes.status, 200, `GET /admin/invoices/${num} failed`)
      assert.equal(detailRes.headers.get('cache-control'), 'private, no-store')
      const detail = (await detailRes.json()) as any
      assert.equal(String(detail.invoice.display_id), num)
      assert.equal(detail.invoice.status, 'paid')
    }

    // 3. GET /admin/invoices/:number/history for BOTH d4u_invoice AND legacy Medusa invoice
    for (const num of [d4uSample, String(legacyPaidNum)]) {
      const histRes = await fetch(`${base}/admin/invoices/${num}/history`, { headers: { cookie: superCookie } })
      assert.equal(histRes.status, 200)
      assert.equal(histRes.headers.get('cache-control'), 'private, no-store')
      const hist = (await histRes.json()) as any
      assert.ok(Array.isArray(hist.events) && hist.events.length >= 1)
    }

    // 4. GET /admin/payment-bills
    const billsRes = await fetch(`${base}/admin/payment-bills?limit=50`, { headers: { cookie: superCookie } })
    const billsRaw = await billsRes.text()
    assert.equal(billsRes.status, 200, `GET /admin/payment-bills failed: ${billsRes.status} ${billsRaw}`)
    assert.equal(billsRes.headers.get('cache-control'), 'private, no-store')
    const bills = JSON.parse(billsRaw) as any
    const billRefsSet = new Set(bills.items.map((i: any) => `${i.source}:${i.ref}`))
    assert.ok(billRefsSet.has(`medusa_invoice:${d4uSample}`))
    assert.ok(billRefsSet.has(`medusa_invoice:${legacyPaidNum}`))

    // 5. GET /admin/payment-bills/:source/:ref (both new & legacy)
    for (const num of [d4uSample, String(legacyPaidNum)]) {
      const billDetRes = await fetch(`${base}/admin/payment-bills/medusa_invoice/${num}`, {
        headers: { cookie: superCookie },
      })
      const billDetRaw = await billDetRes.text()
      assert.equal(billDetRes.status, 200, `GET /admin/payment-bills/medusa_invoice/${num} failed: ${billDetRes.status} ${billDetRaw}`)
      assert.equal(billDetRes.headers.get('cache-control'), 'private, no-store')
      const billDet = JSON.parse(billDetRaw) as any
      assert.equal(billDet.source, 'medusa_invoice')
      assert.equal(billDet.ref, num)
    }

    // 6. GET /admin/payment-bills/:source (single-segment self_serve_deposit route -> 404 for unknown co_id, handled by Fastify!)
    const depositRes = await fetch(`${base}/admin/payment-bills/co_nonexistent_3b`, {
      headers: { cookie: superCookie },
    })
    assert.equal(depositRes.status, 404)
    assert.equal(depositRes.headers.get('x-express-passthrough'), null)

    // 7. POST /admin/payment-bills/pdf (Buffer PDF response + Cache-Control + CSRF Origin + self_serve_deposit 400 + 403 RBAC)
    const pdfNoOrigin = await fetch(`${base}/admin/payment-bills/pdf`, {
      method: 'POST',
      headers: { cookie: superCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ source: 'medusa_invoice', ref: d4uSample }] }),
    })
    assert.equal(pdfNoOrigin.status, 403, 'Cookie POST without allowed Origin must be blocked by IAM CSRF check')

    const pdfForbidden = await fetch(`${base}/admin/payment-bills/pdf`, {
      method: 'POST',
      headers: { cookie: limitedCookie, origin: cfg.appOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ source: 'medusa_invoice', ref: d4uSample }] }),
    })
    assert.equal(pdfForbidden.status, 403)

    const pdfSelfServe = await fetch(`${base}/admin/payment-bills/pdf`, {
      method: 'POST',
      headers: { cookie: superCookie, origin: cfg.appOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ source: 'self_serve_deposit', ref: 'co_sample_1' }] }),
    })
    const pdfSelfServeRaw = await pdfSelfServe.text()
    assert.equal(pdfSelfServe.status, 400, `Expected 400 for self_serve_deposit PDF, got ${pdfSelfServe.status}: ${pdfSelfServeRaw}`)
    assert.equal((JSON.parse(pdfSelfServeRaw) as any).code, SELF_SERVE_PDF_ERROR)

    const pdfOk = await fetch(`${base}/admin/payment-bills/pdf`, {
      method: 'POST',
      headers: { cookie: superCookie, origin: cfg.appOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [
          { source: 'medusa_invoice', ref: d4uSample },
          { source: 'medusa_invoice', ref: String(legacyPaidNum) },
        ],
      }),
    })
    assert.equal(pdfOk.status, 200)
    assert.equal(pdfOk.headers.get('content-type'), 'application/pdf')
    assert.equal(pdfOk.headers.get('cache-control'), 'private, no-store')
    assert.match(pdfOk.headers.get('content-disposition') ?? '', /365d4u-payment-bills\.pdf/)
    const pdfBytes = Buffer.from(await pdfOk.arrayBuffer())
    assert.ok(pdfBytes.length > 500, 'PDF buffer should be non-empty')
    assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-')

    // All 5 retained Express write routes MUST pass through untouched to Express (0 shadowing!)
    const matcher = createRouteMatcher()
    for (const [method, path] of [
      ['POST', '/admin/invoices'],
      ['POST', `/admin/invoices/${d4uSample}`],
      ['POST', `/admin/invoices/${d4uSample}/void`],
      ['POST', `/admin/invoices/${d4uSample}/payment-policy`],
      ['POST', `/admin/invoices/${d4uSample}/resend`],
    ] as const) {
      assert.equal(matcher.match(method, path), undefined, `${method} ${path} must NOT match Fastify manifest`)
      const passRes = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      assert.equal(passRes.status, 200)
      assert.equal(passRes.headers.get('x-express-passthrough'), 'true', `${method} ${path} must hit Express`)
    }
  })

  // ---------------------------------------------------------------------------
  // 10. All 8 P0 Audit Fixes Verification on Real PG17 (P0-01 through P0-08)
  // ---------------------------------------------------------------------------
  await t.test('10. All 8 P0 Fixes (Codex xhigh + Carbon) verified on real PG17', async t2 => {
    const { scope } = makeTrackingLegacyScope(pool)

    // Helper: install realistic LocalWorkflow.prototype.run mock backed by real PG17 tables
    const localWorkflowProto = Object.getPrototypeOf(coreFlows.createOrderWorkflow(scope))
    const makeDoneTx = (val: any) => ({
      getErrors: () => [],
      getState: () => 'done',
      getContext: () => ({
        invoke: new Proxy({}, { get: () => ({ output: val }) }),
      }),
    })
    let workflowHooks: {
      onAfterOrderInsert?: () => Promise<void>
      failBeforeCollection?: boolean
    } = {}
    t2.mock.method(localWorkflowProto, 'run', async function (this: any, _txId: any, input: any) {
      if (this.workflowId === coreFlows.createOrderWorkflow.getName()) {
        const displayId = input.display_id
          ? Number(input.display_id)
          : Number((await pool.query("SELECT nextval('public.order_display_id_seq') AS id")).rows[0].id)
        const orderId = 'order_wf_' + displayId
        const total = input.items.reduce((s: number, it: any) => s + Number(it.unit_price) * Number(it.quantity), 0)
        await pool.query(
          `INSERT INTO public."order" (id, display_id, status, email, currency_code, metadata)
           VALUES ($1, $2, 'pending', $3, 'usd', $4::jsonb)`,
          [orderId, displayId, input.email ?? '', JSON.stringify(input.metadata ?? {})],
        )
        await pool.query(
          `INSERT INTO public.order_summary (id, order_id, version, totals)
           VALUES ($1, $2, 1, $3::jsonb)`,
          ['os_' + orderId, orderId, JSON.stringify({ current_order_total: total, original_order_total: total })],
        )
        for (let i = 0; i < input.items.length; i++) {
          const it = input.items[i]
          const liId = `oli_${orderId}_${i}`
          await pool.query(
            `INSERT INTO public.order_line_item (id, title, unit_price) VALUES ($1, $2, $3)`,
            [liId, it.title, it.unit_price],
          )
          await pool.query(
            `INSERT INTO public.order_item (id, order_id, item_id, version, quantity, unit_price)
             VALUES ($1, $2, $3, 1, $4, $5)`,
            [`oi_${orderId}_${i}`, orderId, liId, it.quantity, it.unit_price],
          )
        }
        if (workflowHooks.onAfterOrderInsert) await workflowHooks.onAfterOrderInsert()
        return makeDoneTx([{ id: orderId }])
      }
      if (this.workflowId === coreFlows.createOrderPaymentCollectionWorkflow.getName()) {
        if (workflowHooks.failBeforeCollection) throw new Error('Simulated crash before payment_collection')
        const pcId = 'pay_col_wf_' + input.order_id
        await pool.query(
          `INSERT INTO public.payment_collection (id, amount, authorized_amount, captured_amount, refunded_amount, currency_code, status)
           VALUES ($1, $2, 0, 0, 0, 'usd', 'not_paid')`,
          [pcId, input.amount],
        )
        await pool.query(
          `INSERT INTO public.order_payment_collection (order_id, payment_collection_id) VALUES ($1, $2)`,
          [input.order_id, pcId],
        )
        return makeDoneTx([{ id: pcId }])
      }
      throw new Error(`Unexpected workflow ${String(this.workflowId)}`)
    })
    const installLegacyWorkflowMocks = (hooks: {
      onAfterOrderInsert?: () => Promise<void>
      failBeforeCollection?: boolean
    } = {}) => {
      workflowHooks = hooks
    }

    // -------------------------------------------------------------------------
    // P0-01: Authentic Medusa 2.23.2 order_shipping + order_shipping_method (NO order_id on order_shipping_method!)
    // -------------------------------------------------------------------------
    {
      // Confirm order_shipping_method genuinely has NO order_id column in PG17!
      const colCheck = await pool.query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'order_shipping_method' AND column_name = 'order_id'`,
      )
      assert.equal(colCheck.rows.length, 0, 'Test schema must NOT add bogus order_id column to order_shipping_method')

      // (a) Legacy invoice with 0 shipping rows
      const noShipNum = Number((await pool.query("SELECT nextval('public.order_display_id_seq') AS id")).rows[0].id)
      await seedLegacyMedusaInvoice(pool, {
        displayId: noShipNum,
        amount: 33,
        actor: 'staff_p01',
        requestKey: sha256('p01-noship:' + noShipNum),
        fingerprint: sha256('p01-noship-fp:' + noShipNum),
      })
      const snapNoShip = await loadLegacyInvoiceOrderSnapshotPg(pool, 'order_legacy_' + noShipNum)
      assert.ok(snapNoShip)
      assert.deepEqual(snapNoShip.shipping_methods, [])

      // (b) Multi-version + return shipping rows: only active version with return_id IS NULL returned
      const multiShipNum = Number((await pool.query("SELECT nextval('public.order_display_id_seq') AS id")).rows[0].id)
      await seedLegacyMedusaInvoice(pool, {
        displayId: multiShipNum,
        amount: 55,
        actor: 'staff_p01',
        requestKey: sha256('p01-multiship:' + multiShipNum),
        fingerprint: sha256('p01-multiship-fp:' + multiShipNum),
      })
      const multiOrderId = 'order_legacy_' + multiShipNum
      await pool.query(`UPDATE public."order" SET version = 2 WHERE id = $1`, [multiOrderId])
      await pool.query(`UPDATE public.order_summary SET version = 2 WHERE order_id = $1`, [multiOrderId])
      await pool.query(`UPDATE public.order_item SET version = 2 WHERE order_id = $1`, [multiOrderId])
      await pool.query(`
        INSERT INTO public.order_shipping_method (id, name, amount) VALUES
          ('sm_v1', 'Old Version Shipping', 10),
          ('sm_v2_ok', 'Express Courier', 15),
          ('sm_v2_ret', 'Return Label', 12),
          ('sm_v2_del', 'Deleted Method', 8)
      `)
      await pool.query(`
        INSERT INTO public.order_shipping (id, order_id, version, shipping_method_id, return_id, deleted_at) VALUES
          ('osh_v1', $1, 1, 'sm_v1', NULL, NULL),
          ('osh_v2_ok', $1, 2, 'sm_v2_ok', NULL, NULL),
          ('osh_v2_ret', $1, 2, 'sm_v2_ret', 'ret_123', NULL),
          ('osh_v2_del', $1, 2, 'sm_v2_del', NULL, now())
      `, [multiOrderId])
      const snapMulti = await loadLegacyInvoiceOrderSnapshotPg(pool, multiOrderId)
      assert.ok(snapMulti)
      assert.equal(snapMulti.shipping_methods.length, 1)
      assert.equal(snapMulti.shipping_methods[0].id, 'sm_v2_ok')
      assert.equal(snapMulti.shipping_methods[0].name, 'Express Courier')

      // (c) OFF-mode createInvoice + readback succeeds without 42703!
      setEnv({ D4U_INVOICE_WRITE_MODE: 'off', D4U_INVOICE_WRITE_CHANNELS: '' })
      installLegacyWorkflowMocks()
      const offCreated = await createInvoice(
        scope,
        { items: [{ title: 'P0-01 OFF Mode Bill', quantity: 1, unit_price: '42.00' }], email: 'p01@example.com' },
        'staff_p01',
        randomUUID(),
        { writeChannel: 'admin', suppressEmail: true },
      )
      assert.ok(String(offCreated.id).startsWith('order_wf_'))
      const offDetail = await invoiceStaffDetail(null, String(offCreated.display_id))
      assert.equal(offDetail.invoice.display_id, offCreated.display_id)
      const mixedReport = await listInvoiceReport(null, { limit: 50 })
      assert.ok(mixedReport.invoices.some((i: any) => String(i.display_id) === String(offCreated.display_id)))
    }

    // -------------------------------------------------------------------------
    // P0-02: Shared mutex across old & new write paths prevents concurrent double-creation
    // -------------------------------------------------------------------------
    {
      let releaseOrderInsert!: () => void
      const orderInserted = new Promise<void>(resolve => {
        installLegacyWorkflowMocks({
          onAfterOrderInsert: async () => {
            resolve()
            await new Promise<void>(r => { releaseOrderInsert = r })
          },
        })
      })
      const sharedReqId = randomUUID()
      const sharedActor = 'api:woocommerce-compat'
      const sharedInput = { items: [{ title: 'P0-02 Race Bill', quantity: 1, unit_price: '66.00' }], note: 'Race' }

      // Instance 1 starts under write=OFF (legacy path) and pauses mid-workflow
      setEnv({ D4U_INVOICE_WRITE_MODE: 'off', D4U_INVOICE_WRITE_CHANNELS: '' })
      const pLegacy = createInvoice(scope, sharedInput, sharedActor, sharedReqId, {
        writeChannel: 'crm',
        suppressEmail: true,
      })
      await orderInserted

      // Instance 2 arrives concurrently for the EXACT same requestId under write=ALL (PG path)
      setEnv({ D4U_INVOICE_WRITE_MODE: 'all', D4U_INVOICE_WRITE_CHANNELS: '' })
      const pPg = createInvoice(scope, sharedInput, sharedActor, sharedReqId, {
        writeChannel: 'crm',
        suppressEmail: true,
      })
      // Give pPg a tick to confirm it waits on the shared lock instead of racing into d4u_invoice
      await new Promise(r => setTimeout(r, 30))
      const reqHash = sha256(sharedActor + ':' + sharedReqId)
      const midD4u = await pool.query(`SELECT 1 FROM public.d4u_invoice WHERE request_key = $1`, [reqHash])
      assert.equal(midD4u.rows.length, 0, 'PG path must wait on shared lock while legacy path is in flight')

      releaseOrderInsert()
      const [resLegacy, resPg] = await Promise.all([pLegacy, pPg])
      assert.equal(resLegacy.display_id, resPg.display_id, 'Both concurrent callers must converge on 1 display_id')
      assert.equal(resLegacy.id, resPg.id)
      assert.equal(resLegacy.payment_path, resPg.payment_path)
      const totalD4u = await pool.query(`SELECT count(*) FROM public.d4u_invoice WHERE request_key = $1`, [reqHash])
      const totalLegacy = await pool.query(
        `SELECT count(*) FROM public."order" WHERE metadata->>'invoice_request_key' = $1 AND deleted_at IS NULL`,
        [reqHash],
      )
      assert.equal(Number(totalD4u.rows[0].count) + Number(totalLegacy.rows[0].count), 1, 'Strictly 1 invoice across both tables')
    }

    // -------------------------------------------------------------------------
    // P0-03: Interrupted half-built native order recovered on cross-mode retry (not misreported as replay)
    // -------------------------------------------------------------------------
    {
      // Case A: crashed right after "order" commit (missing BOTH payment_collection & invoice:<no>)
      const actorA = 'staff_p03_a'
      const reqA = randomUUID()
      const inputA = { items: [{ title: 'P0-03 Half Order A', quantity: 1, unit_price: '71.00' }], email: 'p03a@example.com' }
      setEnv({ D4U_INVOICE_WRITE_MODE: 'off', D4U_INVOICE_WRITE_CHANNELS: '' })
      installLegacyWorkflowMocks({ failBeforeCollection: true })
      await assert.rejects(
        () => createInvoice(scope, inputA, actorA, reqA, { writeChannel: 'admin', suppressEmail: true }),
        /Simulated crash before payment_collection/,
      )
      const keyA = sha256(actorA + ':' + reqA)
      const partialOrderA = (await pool.query(
        `SELECT id, display_id::text FROM public."order" WHERE metadata->>'invoice_request_key' = $1`,
        [keyA],
      )).rows[0]
      assert.ok(partialOrderA, 'Native order row committed before crash')
      await assert.rejects(() => invoiceRecord(partialOrderA.display_id), /Invoice not found/)

      // Now switch to write=ALL and retry the SAME requestId!
      setEnv({ D4U_INVOICE_WRITE_MODE: 'all' })
      installLegacyWorkflowMocks()
      const onRecordCallsA: Array<{ orderId: string; displayId: string; replayed: boolean }> = []
      const recoveredA = await createInvoice(scope, inputA, actorA, reqA, {
        writeChannel: 'admin',
        suppressEmail: true,
        onRecordTx: async (_tx, info) => { onRecordCallsA.push(info) },
      })
      assert.equal(String(recoveredA.display_id), partialOrderA.display_id)
      assert.equal(recoveredA.id, partialOrderA.id)
      assert.equal(onRecordCallsA.length, 1)
      assert.equal(onRecordCallsA[0].replayed, false, 'Completing a half-built order must not falsely claim already-replayed')
      const savedA = await invoiceRecord(partialOrderA.display_id)
      assert.equal(savedA.order_id, partialOrderA.id)
      assert.ok(savedA.payment_collection_id, 'Missing payment_collection must be backfilled')
      assert.equal(
        Number((await pool.query(`SELECT count(*) FROM public.d4u_invoice WHERE request_key = $1`, [keyA])).rows[0].count),
        0,
        'Must not double-create into d4u_invoice',
      )

      // Case B: crashed right after payment_collection commit (missing invoice:<no> document only)
      const actorB = 'staff_p03_b'
      const reqB = randomUUID()
      const inputB = { items: [{ title: 'P0-03 Half Order B', quantity: 1, unit_price: '72.00' }], email: 'p03b@example.com' }
      setEnv({ D4U_INVOICE_WRITE_MODE: 'off' })
      installLegacyWorkflowMocks()
      await assert.rejects(
        () => createInvoice(scope, inputB, actorB, reqB, {
          writeChannel: 'admin',
          suppressEmail: true,
          onRecordTx: async () => { throw new Error('Simulated crash on invoice:<no> tx') },
        }),
        /Simulated crash on invoice:<no> tx/,
      )
      const keyB = sha256(actorB + ':' + reqB)
      const partialOrderB = (await pool.query(
        `SELECT id, display_id::text FROM public."order" WHERE metadata->>'invoice_request_key' = $1`,
        [keyB],
      )).rows[0]
      assert.ok(partialOrderB)
      await assert.rejects(() => invoiceRecord(partialOrderB.display_id), /Invoice not found/)

      setEnv({ D4U_INVOICE_WRITE_MODE: 'all' })
      const recoveredB = await createInvoice(scope, inputB, actorB, reqB, {
        writeChannel: 'admin',
        suppressEmail: true,
      })
      assert.equal(String(recoveredB.display_id), partialOrderB.display_id)
      assert.equal((await invoiceRecord(partialOrderB.display_id)).order_id, partialOrderB.id)
    }

    // -------------------------------------------------------------------------
    // P0-04: Woo Bill atomic same-transaction binding (rollback on failure + 0 409 + write-only repair)
    // -------------------------------------------------------------------------
    {
      setEnv({ D4U_INVOICE_WRITE_MODE: 'channels', D4U_INVOICE_WRITE_CHANNELS: 'woo_bill' })
      const repo = new WooRepository(scope, pool)

      // (a) Conflicting medusa_invoice_id on order:<id> must roll back d4u_invoice atomically (0 orphan, 0 409)
      const badWooNum = '106101'
      const badWooTok = randomBytes(32).toString('hex')
      const badWooKey = 'wc_order_P04Fail000001'
      await pool.query(
        `INSERT INTO public.d4u_woo_payment_link (order_number, key_hash, token, amount) VALUES ($1::bigint, $2, $3, 44.00)`,
        [badWooNum, sha256(badWooNum + ':' + badWooKey), badWooTok],
      )
      await pool.query(
        `INSERT INTO public.d4u_content_record (id, key, payload) VALUES ($1, $2, $3::jsonb)`,
        [
          'woo_bill_' + badWooNum,
          'order:' + badWooNum,
          JSON.stringify({
            id: Number(badWooNum),
            type: 'shop_order',
            status: 'wc-pending',
            currency: 'USD',
            total_amount: '44.00',
            medusa_invoice_id: 'inv_ALREADY_BOUND_OTHER',
            date_created_gmt: '2026-06-01 10:00:00',
            items: [{ type: 'line_item', name: 'P0-04 Fail Rollback' }],
          }),
        ],
      )
      await assert.rejects(
        () => resolveWooInvoice(scope, badWooNum, badWooKey, 'payment'),
        /Invoice unavailable for payment\./,
      )
      assert.equal(await findD4uInvoiceByDisplayId(pool, badWooNum), null, 'd4u_invoice MUST roll back cleanly on binding failure')
      // Also verify unbound archive stays 100% readable without 409 when a tx fails mid-promotion
      const badWooNum2 = '106103'
      const badWooTok2 = randomBytes(32).toString('hex')
      const badWooKey2 = 'wc_order_P04Fail000003'
      await pool.query(
        `INSERT INTO public.d4u_woo_payment_link (order_number, key_hash, token, amount) VALUES ($1::bigint, $2, $3, 46.00)`,
        [badWooNum2, sha256(badWooNum2 + ':' + badWooKey2), badWooTok2],
      )
      await pool.query(
        `INSERT INTO public.d4u_content_record (id, key, payload) VALUES ($1, $2, $3::jsonb)`,
        [
          'woo_bill_' + badWooNum2,
          'order:' + badWooNum2,
          JSON.stringify({
            id: Number(badWooNum2),
            type: 'shop_order',
            status: 'wc-pending',
            currency: 'USD',
            total_amount: '46.00',
            date_created_gmt: '2026-06-01 10:00:00',
            items: [{ type: 'line_item', name: 'P0-04 Mid-Tx Fail' }],
          }),
        ],
      )
      await assert.rejects(
        () => createInvoice(
          scope,
          { items: [{ title: 'P0-04 Mid-Tx Fail', quantity: 1, unit_price: '46.00' }] },
          'api:woo-bill',
          randomUUID(),
          {
            legacy: { display_id: Number(badWooNum2), token: badWooTok2 },
            writeChannel: 'woo_bill',
            suppressEmail: true,
            onRecordTx: async () => { throw new Error('Simulated order:<id> bind crash') },
          },
        ),
        /Simulated order:<id> bind crash/,
      )
      assert.equal(await findD4uInvoiceByDisplayId(pool, badWooNum2), null, 'd4u_invoice MUST roll back cleanly on mid-tx crash')
      const badStatus2 = await repo.status([badWooNum2])
      assert.equal(badStatus2[badWooNum2]?.exists, true, 'Unbound Woo archive remains healthy with 0 409 conflict after rollback')

      // (b) Normal promotion binds medusa_invoice_id in the SAME PG transaction -> concurrent status & list never 409
      const okWooNum = '106102'
      const okWooTok = randomBytes(32).toString('hex')
      const okWooKey = 'wc_order_P04Pass000002'
      await pool.query(
        `INSERT INTO public.d4u_woo_payment_link (order_number, key_hash, token, amount) VALUES ($1::bigint, $2, $3, 52.00)`,
        [okWooNum, sha256(okWooNum + ':' + okWooKey), okWooTok],
      )
      await pool.query(
        `INSERT INTO public.d4u_content_record (id, key, payload) VALUES ($1, $2, $3::jsonb)`,
        [
          'woo_bill_' + okWooNum,
          'order:' + okWooNum,
          JSON.stringify({
            id: Number(okWooNum),
            type: 'shop_order',
            status: 'wc-pending',
            currency: 'USD',
            total_amount: '52.00',
            date_created_gmt: '2026-06-01 10:00:00',
            items: [{ type: 'line_item', name: 'P0-04 Atomic Promo' }],
          }),
        ],
      )
      const [promotedOk, statusOk, listOk] = await Promise.all([
        resolveWooInvoice(scope, okWooNum, okWooKey, 'payment'),
        repo.status([okWooNum]),
        repo.list({
          status: 'any',
          after: null,
          before: null,
          page: 1,
          per_page: 20,
          order: 'desc',
          orderby: 'date',
          summaryOnly: true,
        }),
      ])
      assert.ok(promotedOk?.record && String(promotedOk.record.order_id).startsWith('inv_'))
      assert.equal(statusOk[okWooNum]?.exists, true)
      assert.ok(listOk.total >= 1)
      const boundOrder = (await pool.query(
        `SELECT payload->>'medusa_invoice_id' AS mid FROM public.d4u_content_record WHERE key = $1`,
        ['order:' + okWooNum],
      )).rows[0]
      assert.equal(boundOrder.mid, promotedOk.record.order_id)

      // (c) Simulate pre-existing valid d4u_invoice missing medusa_invoice_id on order:<id>:
      // preview stays 100% read-only; write repairs atomically!
      await pool.query(
        `UPDATE public.d4u_content_record SET payload = payload - 'medusa_invoice_id' WHERE key = $1`,
        ['order:' + okWooNum],
      )
      const previewOnly = await resolveWooInvoice(scope, okWooNum, okWooKey, 'unified-view')
      assert.ok(previewOnly?.record)
      const stillMissing = (await pool.query(
        `SELECT payload->>'medusa_invoice_id' AS mid FROM public.d4u_content_record WHERE key = $1`,
        ['order:' + okWooNum],
      )).rows[0]
      assert.equal(stillMissing.mid, null, 'Preview MUST stay 100% read-only')
      const repaired = await resolveWooInvoice(scope, okWooNum, okWooKey, 'payment')
      assert.equal(repaired?.record?.order_id, promotedOk.record.order_id)
      const repairedMid = (await pool.query(
        `SELECT payload->>'medusa_invoice_id' AS mid FROM public.d4u_content_record WHERE key = $1`,
        ['order:' + okWooNum],
      )).rows[0]
      assert.equal(repairedMid.mid, promotedOk.record.order_id, 'Write path must atomically repair missing medusa_invoice_id')
    }

    // -------------------------------------------------------------------------
    // P0-05: Woo Bill d4u_invoice legacy_status guard blocks double debit, syncs resolve & admin, blocks void
    // -------------------------------------------------------------------------
    {
      setEnv({
        UNIFIED_PAYMENT_INVOICE_ENABLED: 'true',
        D4U_INVOICE_WRITE_MODE: 'channels',
        D4U_INVOICE_WRITE_CHANNELS: 'woo_bill',
        OCEAN_ACCOUNT: '160000',
        OCEAN_TERMINAL: '16000001',
        OCEAN_SECURE_CODE: 'p05-ocean-secret',
      })
      const p05Num = '106505'
      const p05Tok = randomBytes(32).toString('hex')
      const p05Key = 'wc_order_P05Guard00005'
      await pool.query(
        `INSERT INTO public.d4u_woo_payment_link (order_number, key_hash, token, amount) VALUES ($1::bigint, $2, $3, 120.00)`,
        [p05Num, sha256(p05Num + ':' + p05Key), p05Tok],
      )
      await pool.query(
        `INSERT INTO public.d4u_content_record (id, key, payload) VALUES ($1, $2, $3::jsonb)`,
        [
          'woo_bill_' + p05Num,
          'order:' + p05Num,
          JSON.stringify({
            id: Number(p05Num),
            type: 'shop_order',
            status: 'wc-pending',
            currency: 'USD',
            total_amount: '120.00',
            date_created_gmt: '2026-06-01 10:00:00',
            items: [{ type: 'line_item', name: 'P0-05 Double Debit Shield' }],
          }),
        ],
      )

      let captureCalls = 0
      const { psp } = makeFakePsp()
      const guardedPsp: Psp = {
        ...psp,
        async inspect(intent, opts) {
          if (opts.beforeCapture) await opts.beforeCapture()
          captureCalls++
          return psp.inspect(intent, {})
        },
      }
      const core = new UnifiedPaymentCore({
        pool,
        secret: TEST_SECRET,
        gateway: guardedPsp,
        adapter: () => new InvoiceAdapter(scope, pool),
        publish: async () => {},
      })

      // Step 1: Customer creates awaiting_customer PayPal intent (triggers lazy promotion into d4u_invoice)
      const resolvedBefore = await core.resolve({
        version: 1,
        target: { kind: 'legacy_invoice', number: p05Num, key: p05Key },
      })
      assert.equal(resolvedBefore.invoice?.status, 'unpaid')
      const attempt = await core.create(
        {
          version: 1,
          target: { kind: 'legacy_invoice', number: p05Num, key: p05Key },
          channel: 'paypal',
          platform: 'web',
          amount_cents: 12000,
          currency_code: 'usd',
          target_revision: resolvedBefore.target_revision,
          contact: SAMPLE_CONTACT,
        },
        'idem-p05-pp-1',
      )
      assert.equal(attempt.status, 'awaiting_customer')
      const promotedP05 = await findD4uInvoiceByDisplayId(pool, p05Num)
      assert.ok(promotedP05)

      // Step 2: Late old Woo Ocean notification arrives with payment_status='-1' (pending -> wc-on-hold)
      const signNotice = (fields: Record<string, string>) => ({
        ...fields,
        signValue: sha256(RESPONSE_FIELDS.map(k => fields[k] ?? '').join('') + 'p05-ocean-secret'),
      })
      const pendingNotice = signNotice({
        account: '160000',
        terminal: '16000001',
        order_number: p05Num,
        order_currency: 'USD',
        order_amount: '120.00',
        order_notes: '',
        card_number: '411111******1111',
        payment_id: 'OCN_LEGACY_HOLD_505',
        payment_authType: '0',
        payment_status: '-1',
        payment_details: 'Pending bank check',
        payment_risk: '',
      })
      await legacyGatewayResult({
        scope,
        params: { gateway: 'card' },
        method: 'POST',
        headers: {},
        body: Buffer.from(JSON.stringify(pendingNotice)),
      })

      // Step 3: Verify resolve returns on_hold & channels=[], admin detail returns on_hold, void returns 409,
      // and in-flight PayPal confirm is BLOCKED with 0 psp.capture calls!
      const resolvedHeld = await core.resolve({
        version: 1,
        target: { kind: 'legacy_invoice', number: p05Num, key: p05Key },
      })
      assert.equal(resolvedHeld.invoice?.status, 'on_hold')
      assert.deepEqual(resolvedHeld.channels, [])

      const adminHeld = await invoiceStaffDetail(null, p05Num)
      assert.equal(adminHeld.invoice.status, 'on_hold')

      await assert.rejects(
        () => invoiceAction(scope, p05Num, 'staff_p05', 'void'),
        (err: any) => err?.type === 'conflict' && err?.code === 'INVOICE_ON_HOLD',
      )

      const confirmAfterHold = await core.confirm({
        version: 1,
        intent_id: attempt.ref,
        return_token: attempt.return_token!,
        platform: 'web',
      })
      assert.equal(captureCalls, 0, 'In-flight PayPal capture MUST NEVER execute after old Woo pending hold!')
      assert.equal(confirmAfterHold.status, 'cancelled')

      // Step 4: Old Woo Ocean captured notification arrives (payment_status='1' -> wc-processing)
      const capturedNotice = signNotice({
        account: '160000',
        terminal: '16000001',
        order_number: p05Num,
        order_currency: 'USD',
        order_amount: '120.00',
        order_notes: '',
        card_number: '411111******1111',
        payment_id: 'OCN_LEGACY_CAP_505',
        payment_authType: '0',
        payment_status: '1',
        payment_details: 'Approved',
        payment_risk: '',
      })
      await legacyGatewayResult({
        scope,
        params: { gateway: 'card' },
        method: 'POST',
        headers: {},
        body: Buffer.from(JSON.stringify(capturedNotice)),
      })
      const resolvedPaid = await core.resolve({
        version: 1,
        target: { kind: 'legacy_invoice', number: p05Num, key: p05Key },
      })
      assert.equal(resolvedPaid.invoice?.status, 'paid')
      assert.deepEqual(resolvedPaid.channels, [])
      assert.equal((await invoiceStaffDetail(null, p05Num)).invoice.status, 'paid')
      await assert.rejects(
        () => invoiceAction(scope, p05Num, 'staff_p05', 'void'),
        (err: any) => err?.type === 'conflict' && err?.code === 'INVOICE_ON_HOLD',
      )
    }

    // -------------------------------------------------------------------------
    // P0-06: Unpromoted 1xxxxx via legacy /store/invoices/* under unified OFF creates legacy order (NOT null-collection d4u_invoice),
    // and already-promoted d4u_invoice is cleanly rejected by legacy session endpoints
    // -------------------------------------------------------------------------
    {
      setEnv({
        UNIFIED_PAYMENT_INVOICE_ENABLED: 'false',
        D4U_INVOICE_WRITE_MODE: 'all',
        WOO_INVOICE_LINKS_ENABLED: 'true',
      })
      installLegacyWorkflowMocks()

      // (a) Unpromoted 1xxxxx via legacy endpoint ('legacy-payment') creates legacy order with real payment_collection_id!
      const p06Num = '106606'
      const p06Tok = randomBytes(32).toString('hex')
      const p06Key = 'wc_order_P06Leg0000006'
      await pool.query(
        `INSERT INTO public.d4u_woo_payment_link (order_number, key_hash, token, amount) VALUES ($1::bigint, $2, $3, 39.00)`,
        [p06Num, sha256(p06Num + ':' + p06Key), p06Tok],
      )
      await pool.query(
        `INSERT INTO public.d4u_content_record (id, key, payload) VALUES ($1, $2, $3::jsonb)`,
        [
          'woo_bill_' + p06Num,
          'order:' + p06Num,
          JSON.stringify({
            id: Number(p06Num),
            type: 'shop_order',
            status: 'wc-pending',
            currency: 'USD',
            total_amount: '39.00',
            date_created_gmt: '2026-06-01 10:00:00',
            items: [{ type: 'line_item', name: 'P0-06 Legacy Checkout Item' }],
          }),
        ],
      )
      const legacyRes = await resolveWooInvoice(scope, p06Num, p06Key, 'legacy-payment')
      assert.ok(legacyRes?.record)
      assert.equal(await findD4uInvoiceByDisplayId(pool, p06Num), null, 'Legacy checkout promotion must NOT create d4u_invoice')
      assert.ok(legacyRes.record.payment_collection_id, 'Legacy checkout promotion must have real payment_collection_id')

      // (b) Existing d4u_invoice hitting legacy session endpoints (changeInvoicePaymentMethod / beginInvoicePayment / completeInvoicePayment)
      // AND storeInvoiceEndpoint('token', 'payment') is cleanly rejected with CONFLICT UNIFIED_CHECKOUT_REQUIRED (never null to createPaymentSession!)
      const existingD4u = await createInvoice(
        scope,
        { items: [{ title: 'P0-06 PG Only', quantity: 1, unit_price: '20.00' }] },
        'staff_p06',
        randomUUID(),
        { writeChannel: 'admin', suppressEmail: true },
      )
      const existingD4uRec = await findD4uInvoiceByDisplayId(pool, String(existingD4u.display_id))
      assert.ok(existingD4uRec)
      const postLocallyBefore = scope.getCounts().postLocallyCalls
      await assert.rejects(
        () => changeInvoicePaymentMethod(scope, existingD4uRec, { provider_id: 'pp_paypal_paypal', payment_version: 0 }),
        (err: any) => err?.type === 'conflict' && err?.code === 'UNIFIED_CHECKOUT_REQUIRED',
      )
      await assert.rejects(
        () => beginInvoicePayment(scope, existingD4uRec, { provider_id: 'pp_paypal_paypal' }, '127.0.0.1'),
        (err: any) => err?.type === 'conflict' && err?.code === 'UNIFIED_CHECKOUT_REQUIRED',
      )
      await assert.rejects(
        () => completeInvoicePayment(scope, existingD4uRec, 'payment_return'),
        (err: any) => err?.type === 'conflict' && err?.code === 'UNIFIED_CHECKOUT_REQUIRED',
      )
      const legacyPayEp = storeInvoiceEndpoint('token', 'payment')
      await assert.rejects(
        () => legacyPayEp(
          {
            scope,
            params: { token: invoicePayPath(existingD4uRec).slice('/pay/'.length) },
            headers: {},
            body: { terms_accepted: true, provider_id: 'pp_paypal_paypal' },
          } as any,
          { setHeader: () => {}, json: () => {} } as any,
        ),
        (err: any) => err?.type === 'conflict' && err?.code === 'UNIFIED_CHECKOUT_REQUIRED',
      )
      assert.equal(scope.getCounts().postLocallyCalls, postLocallyBefore, 'createPaymentSession(null) must NEVER be invoked')
      setEnv({ UNIFIED_PAYMENT_INVOICE_ENABLED: 'true' })
    }

    // -------------------------------------------------------------------------
    // P0-07: Fixed-point parser accepts 999999.06 (string & number), 1000000, 0.01, 19.99, 1e-2; rejects >2dp & >1M; CRM 200
    // -------------------------------------------------------------------------
    {
      for (const [val, expected] of [
        ['999999.06', 99999906],
        [999999.06, 99999906],
        ['1000000', 100000000],
        [1000000, 100000000],
        [1e6, 100000000],
        ['0.01', 1],
        [0.01, 1],
        [1e-2, 1],
        ['19.99', 1999],
        [19.99, 1999],
        ['19.9900', 1999],
      ] as const) {
        assert.equal(parseMajorToCents(val), expected, `parseMajorToCents(${String(val)})`)
        assert.equal(parseMajorToCentsBigInt(val), BigInt(expected))
      }
      for (const bad of ['1000000.01', 1000000.01, '1.234', 1.234, '-1', -1, 0, '0', NaN, Infinity, -Infinity, 1e-7]) {
        assert.throws(() => parseMajorToCents(bad as any), `parseMajorToCents(${String(bad)}) must throw`)
      }

      // CRM auto_create_order with "999999.06" returns 200 and stores exact 99999906 cents (both OFF and ALL)!
      setEnv({ D4U_INVOICE_WRITE_MODE: 'all' })
      const repo = new WooRepository(scope, pool)
      const handler = crmWebsiteInvoice({ createInvoice, invoiceRecord, repository: () => repo })
      let crmStatus = 0
      let crmBody: any = null
      await handler(
        {
          scope,
          socket: { remoteAddress: '127.0.0.1' },
          headers: { 'x-forwarded-for': '192.0.2.50', 'idempotency-key': 'payment-request:p07_999999_06' },
          body: {
            name: 'High Value Diamond Set',
            amount: '999999.06',
            crm_id: '7770007',
            request_id: 'payment-request:p07_999999_06',
            currency: 'USD',
          },
        } as any,
        {
          setHeader: () => {},
          status: (c: number) => { crmStatus = c; return { json: (b: any) => { crmBody = b } } },
        } as any,
      )
      assert.equal(crmStatus, 200)
      assert.equal(crmBody.success, true)
      const crmBig = await findD4uInvoiceByDisplayId(pool, String(crmBody.order_id))
      assert.ok(crmBig)
      assert.equal(crmBig.amount_cents, 99999906)
    }

    // -------------------------------------------------------------------------
    // P0-08: Unicode-safe audit truncation on real PG17 jsonb (499 ASCII + emoji, empty, 2000 & 2001 bounds)
    // -------------------------------------------------------------------------
    {
      setEnv({ D4U_INVOICE_WRITE_MODE: 'all' })
      const emojiNote = 'a'.repeat(499) + '😀'
      assert.equal(emojiNote.length, 501, '499 ASCII + surrogate-pair emoji has UTF-16 length 501')

      // (a) 499 + emoji commits BOTH d4u_invoice and d4u_invoice_audit (real jsonb) cleanly!
      const emojiInv = await createInvoice(
        scope,
        { items: [{ title: 'P0-08 Emoji Note', quantity: 1, unit_price: '15.00' }], note: emojiNote },
        'staff_p08',
        randomUUID(),
        { writeChannel: 'admin', suppressEmail: true },
      )
      const emojiPg = await findD4uInvoiceByDisplayId(pool, String(emojiInv.display_id))
      assert.ok(emojiPg)
      assert.equal(emojiPg.note, emojiNote, 'Original business note must be preserved verbatim')
      const emojiAudit = (await pool.query(
        `SELECT after_value FROM public.d4u_invoice_audit WHERE invoice_number = $1 AND operation = 'CREATE'`,
        [String(emojiInv.display_id)],
      )).rows[0]
      assert.ok(emojiAudit?.after_value)
      assert.equal(emojiAudit.after_value.note, emojiNote, 'Audit jsonb must preserve intact emoji without lone surrogate')

      // (b) Empty note commits cleanly
      const emptyNoteInv = await createInvoice(
        scope,
        { items: [{ title: 'P0-08 Empty Note', quantity: 1, unit_price: '10.00' }], note: '' },
        'staff_p08',
        randomUUID(),
        { writeChannel: 'admin', suppressEmail: true },
      )
      assert.equal((await findD4uInvoiceByDisplayId(pool, String(emptyNoteInv.display_id)))?.note, '')

      // (c) 2000-char note (with emojis spanning the 500-code-point audit boundary) commits cleanly
      const maxNote = 'b'.repeat(499) + '😀' + 'c'.repeat(1499)
      assert.equal(maxNote.length, 2000)
      const maxNoteInv = await createInvoice(
        scope,
        { items: [{ title: 'P0-08 Max 2000 Note', quantity: 1, unit_price: '10.00' }], note: maxNote },
        'staff_p08',
        randomUUID(),
        { writeChannel: 'admin', suppressEmail: true },
      )
      assert.equal((await findD4uInvoiceByDisplayId(pool, String(maxNoteInv.display_id)))?.note, maxNote)

      // (d) 2001-char note strictly rejected before insert
      await assert.rejects(
        () => createInvoice(
          scope,
          { items: [{ title: 'P0-08 Overlong Note', quantity: 1, unit_price: '10.00' }], note: 'x'.repeat(2001) },
          'staff_p08',
          randomUUID(),
          { writeChannel: 'admin', suppressEmail: true },
        ),
        /Notes must be 2,000 characters or fewer\./,
      )
    }
  })
})
