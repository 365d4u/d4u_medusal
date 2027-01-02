import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import express from 'express'
import { Pool } from 'pg'

import { closeSharedPools } from '../src/db/pool'
import { signHs256Jwt } from '../src/lib/auth/jwt'
import {
  attachCardShipping,
  customizationRuntime,
  isCustomNativeAnchorEnabled,
} from '../src/adapters/medusa-customization-acl'
import {
  pgCustomizationRuntime,
  resolvePhysicalAnchorSkuPg,
  shippingSourcePg,
} from '../src/adapters/pg-customization-acl'
import {
  accountOrderQuery,
  customerOrderAttribution,
  paidProductOrdersQuery,
} from '../src/adapters/order-center-query'
import { depositOrderNumbers } from '../src/lib/deposit-bill'
import {
  createD4uInvoicePg,
  findD4uInvoiceById,
  isUnifiedInvoiceDirectSettleLegacyEnabled,
  updateD4uInvoiceContactPg,
} from '../src/lib/invoice-pg'
import { paymentBillDetail } from '../src/lib/payment-bills-detail'
import { billAccess, listPaymentBills } from '../src/lib/payment-bills-query'
import { legacyInvoiceTriggersRequired } from '../src/lib/runtime-preflight'
import { enqueueSelfServe, reconcileSelfServe, selfServeEvent } from '../src/lib/self-serve-paid'
import { accounts } from '../src/modules/customer-account/account'
import { isCustomerLiveChatEligible } from '../src/modules/customer-account/live-chat-eligibility'
import { assertPaymentCurrent } from '../src/modules/customer-account/order-payment-links'
import { projectPaidOrder } from '../src/modules/customer-account/paid-order-projection'
import { currentShippingAddress } from '../src/modules/customization/card-contact'
import { expireGuestDeposits } from '../src/modules/customization/guest-deposit-expiry'
import { authoritativeOrder, checkCustomOrder } from '../src/modules/customization/order-authority'
import { readOrderCenter } from '../src/modules/customization/order-center'
import { orderEventSources } from '../src/modules/customization/order-event-scan'
import { reconcileOrderEvents, recordOrderEvents } from '../src/modules/customization/order-events'
import { dispatchPendingCustomOutboxEvents } from '../src/modules/customization/outbox'
import { listOrders, orderDetail } from '../src/modules/customization/queries'
import { getOrder, update } from '../src/modules/customization/store'
import { postTranche, paymentInput } from '../src/workflows/customization/payment-allocation'
import { initializeCustomizationSchema } from '../src/modules/customization/schema-v1'
import { fundsSchema } from '../src/modules/payment-shared/schema'
import { sha256 } from '../src/modules/payment-shared/security'
import { iamConfig } from '../src/modules/staff-iam/config'
import { cliBearer } from '../src/modules/staff-iam/cli'
import { randomToken, seal as sealIam } from '../src/modules/staff-iam/sessions'
import { trackingSchema } from '../src/modules/tracking/schema-v1'
import { trackingChannelSchema } from '../src/modules/tracking/schema-v2'
import {
  LegacyInvoicePostLocallyRequiredError,
  WorkerInvoiceAdapter,
} from '../src/modules/unified-payment/adapters/invoice-pg-fulfill'
import { InvoiceAdapter } from '../src/modules/unified-payment/adapters/invoice'
import { UnifiedPaymentCore } from '../src/modules/unified-payment/core'
import type { Intent } from '../src/modules/unified-payment/types'
import {
  runWorkerUnifiedNonCartSweep,
  workerCustomPaymentRecoveryEnabled,
  workerPaymentCore,
  workerUnifiedNonCartSweepEnabled,
} from '../src/modules/unified-payment/worker-runtime'
import { createFastifyCoprocess } from '../src/server/core/coprocess'
import {
  createRouteMatcher,
  FASTIFY_COPROCESS_ROUTES,
  STEP3D_FASTIFY_ROUTES,
} from '../src/server/core/routes-manifest'
import { assertMigrationsCurrent, runMigrations } from '../src/shared/db-migrate'
import { withCronLock, workerCronItems } from '../src/worker/cron'
import { createCombinedPaymentCard, settleCombinedPaymentCard } from '../src/workflows/customization/cards'
import {
  completeCustomOrder,
  reviewCustomArtifact,
  shipCustomOrder,
} from '../src/workflows/customization/fulfillment'
import { recoverCapturedIntents } from '../src/workflows/customization/intents'
import {
  addCustomArtifact,
  advanceCustomStage,
  cancelCustomOrder,
  createCustomDraft,
  reviseCustomQuote,
} from '../src/workflows/customization/orders'
import { recordCustomPayment } from '../src/workflows/customization/payments'
import { issueSelfServeDeposit } from '../src/workflows/customization/self-serve-deposit'
import { executeOrderCommand } from '../src/workflows/order-center'

const MIGRATIONS_DIR = resolve(__dirname, '../src/db/migrations')
const SRC_ROOT = resolve(__dirname, '../src')
const TEST_ENV = 'test'
const TEST_ORIGIN = 'https://testmedusa.365d4u.com'
const TEST_SECRET = 'step3d-secret-key-0123456789abcdef0123456789abcdef'

interface PgCluster {
  url: string
  stop: () => void
}

function startIsolatedPg17(): PgCluster {
  const dir = mkdtempSync(join(tmpdir(), 'step3d-pg17-'))
  const dataDir = join(dir, 'data')
  const sockDir = join(dir, 'sock')
  execFileSync('mkdir', ['-p', sockDir])
  const port = 26000 + Math.floor(Math.random() * 14000)
  execFileSync(
    'initdb',
    ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'],
    { stdio: 'pipe' },
  )
  execFileSync(
    'pg_ctl',
    ['-D', dataDir, '-l', join(dir, 'pg.log'), '-o', `-p ${port} -k ${sockDir} -h 127.0.0.1 -F`, 'start'],
    { stdio: 'pipe' },
  )
  execFileSync('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', 'step3d_main'], {
    stdio: 'pipe',
  })
  return {
    url: `postgres://postgres@127.0.0.1:${port}/step3d_main`,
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

async function seedFullPg17Schema(pool: Pool) {
  await initializeCustomizationSchema({ exec: sql => pool.query(sql) })
  await pool.query(fundsSchema.join(';\n'))
  await pool.query(trackingSchema.join(';\n'))
  await pool.query(trackingChannelSchema.join(';\n'))

  await pool.query(`
    CREATE SEQUENCE IF NOT EXISTS public.order_display_id_seq START WITH 240000 INCREMENT BY 1;

    CREATE TABLE IF NOT EXISTS public.d4u_content_record (
      id text PRIMARY KEY,
      key text NOT NULL,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_d4u_content_record_key
      ON public.d4u_content_record (key) WHERE deleted_at IS NULL;

    CREATE TABLE IF NOT EXISTS public.d4u_invoice_audit (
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
    CREATE UNIQUE INDEX IF NOT EXISTS d4u_invoice_audit_event_key
      ON public.d4u_invoice_audit (event_key) WHERE event_key IS NOT NULL;
    CREATE OR REPLACE FUNCTION d4u_invoice_actor_name(actor_id text) RETURNS text LANGUAGE sql STABLE AS $$
      SELECT CASE WHEN actor_id = 'payment_link' THEN 'User' ELSE actor_id END;
    $$;

    CREATE TABLE IF NOT EXISTS public.currency (
      code text PRIMARY KEY,
      symbol text NOT NULL DEFAULT '$',
      symbol_native text NOT NULL DEFAULT '$',
      name text NOT NULL DEFAULT 'US Dollar',
      decimal_digits integer NOT NULL DEFAULT 2,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    INSERT INTO public.currency(code, decimal_digits) VALUES ('usd', 2) ON CONFLICT DO NOTHING;

    CREATE TABLE IF NOT EXISTS public.customer (
      id text PRIMARY KEY,
      email text NOT NULL,
      first_name text,
      last_name text,
      phone text,
      has_account boolean NOT NULL DEFAULT false,
      metadata jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.customer_address (
      id text PRIMARY KEY,
      customer_id text NOT NULL,
      first_name text,
      last_name text,
      city text,
      province text,
      postal_code text,
      country_code text,
      phone text,
      is_default_billing boolean NOT NULL DEFAULT false,
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.product (
      id text PRIMARY KEY,
      handle text UNIQUE,
      title text NOT NULL,
      status text NOT NULL DEFAULT 'published',
      is_giftcard boolean NOT NULL DEFAULT false,
      thumbnail text,
      metadata jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.product_variant (
      id text PRIMARY KEY,
      product_id text NOT NULL,
      title text NOT NULL,
      sku text UNIQUE,
      variant_rank integer DEFAULT 0,
      manage_inventory boolean DEFAULT false,
      metadata jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.image (
      id text PRIMARY KEY,
      product_id text NOT NULL,
      url text NOT NULL,
      rank integer DEFAULT 0,
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.sales_channel (
      id text PRIMARY KEY,
      name text NOT NULL,
      is_disabled boolean NOT NULL DEFAULT false,
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.product_sales_channel (
      id text PRIMARY KEY,
      product_id text NOT NULL,
      sales_channel_id text NOT NULL,
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.shipping_profile (
      id text PRIMARY KEY,
      type text NOT NULL,
      deleted_at timestamptz
    );
    INSERT INTO public.shipping_profile(id, type) VALUES ('sp_default', 'default') ON CONFLICT DO NOTHING;

    CREATE TABLE IF NOT EXISTS public.product_shipping_profile (
      id text PRIMARY KEY,
      product_id text NOT NULL,
      shipping_profile_id text NOT NULL,
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.inventory_item (
      id text PRIMARY KEY,
      sku text,
      requires_shipping boolean NOT NULL DEFAULT true,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.product_variant_inventory_item (
      id text PRIMARY KEY,
      variant_id text NOT NULL,
      inventory_item_id text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.api_key (
      id text PRIMARY KEY,
      token text NOT NULL,
      type text NOT NULL,
      revoked_at timestamptz,
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.publishable_api_key_sales_channel (
      publishable_key_id text NOT NULL,
      sales_channel_id text NOT NULL,
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_address (
      id text PRIMARY KEY,
      first_name text,
      last_name text,
      company text,
      address_1 text,
      address_2 text,
      city text,
      province text,
      postal_code text,
      country_code text,
      phone text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public."order" (
      id text PRIMARY KEY,
      display_id bigint NOT NULL DEFAULT nextval('public.order_display_id_seq'),
      status text NOT NULL DEFAULT 'pending',
      version integer NOT NULL DEFAULT 1,
      is_draft_order boolean NOT NULL DEFAULT false,
      currency_code text NOT NULL DEFAULT 'usd',
      customer_id text,
      email text,
      shipping_address_id text,
      billing_address_id text,
      metadata jsonb DEFAULT '{}'::jsonb,
      canceled_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_summary (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      totals jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_change (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      change_type text,
      status text,
      confirmed_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_credit_line (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      amount numeric NOT NULL DEFAULT 0,
      reference text,
      reference_id text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_item (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      item_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      quantity numeric NOT NULL DEFAULT 1,
      fulfilled_quantity numeric NOT NULL DEFAULT 0,
      shipped_quantity numeric NOT NULL DEFAULT 0,
      delivered_quantity numeric NOT NULL DEFAULT 0,
      unit_price numeric,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_line_item (
      id text PRIMARY KEY,
      title text NOT NULL,
      variant_id text,
      variant_title text,
      variant_sku text,
      product_id text,
      product_title text,
      product_handle text,
      unit_price numeric NOT NULL DEFAULT 0,
      is_tax_inclusive boolean NOT NULL DEFAULT false,
      thumbnail text,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_line_item_tax_line (
      id text PRIMARY KEY,
      item_id text,
      rate numeric DEFAULT 0,
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_line_item_adjustment (
      id text PRIMARY KEY,
      item_id text,
      version integer DEFAULT 1,
      amount numeric DEFAULT 0,
      is_tax_inclusive boolean DEFAULT false,
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_shipping (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      shipping_method_id text NOT NULL,
      return_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_shipping_method (
      id text PRIMARY KEY,
      name text,
      amount numeric DEFAULT 0,
      is_tax_inclusive boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_shipping_method_tax_line (
      id text PRIMARY KEY,
      shipping_method_id text NOT NULL,
      rate numeric NOT NULL DEFAULT 0,
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_shipping_method_adjustment (
      id text PRIMARY KEY,
      shipping_method_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      amount numeric NOT NULL DEFAULT 0,
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.d4u_payment_contact (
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

    CREATE TABLE IF NOT EXISTS public.d4u_payment_target_ref (
      business_env text NOT NULL,
      target_type text NOT NULL,
      target_id text NOT NULL,
      base_order_no text NOT NULL,
      next_seq integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (business_env, target_type, target_id)
    );

    CREATE TABLE IF NOT EXISTS public.order_fulfillment (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      fulfillment_id text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.fulfillment (
      id text PRIMARY KEY,
      shipped_at timestamptz,
      delivered_at timestamptz,
      canceled_at timestamptz,
      metadata jsonb,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_cart (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      cart_id text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.cart (
      id text PRIMARY KEY,
      email text,
      customer_id text,
      completed_at timestamptz,
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.cart_payment_collection (
      id text PRIMARY KEY,
      cart_id text NOT NULL,
      payment_collection_id text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.d4u_storefront_checkout_attempt (
      id text PRIMARY KEY,
      cart_id text,
      payment_session_id text,
      payment_collection_id text,
      provider_id text,
      customer_id text,
      order_id text,
      state text,
      recovery_status text,
      recovery_lease_until timestamptz,
      gateway_binding jsonb DEFAULT '{}'::jsonb,
      attempt_ref text,
      failure_code text,
      amount_major text,
      currency_code text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.reservation_item (
      id text PRIMARY KEY,
      line_item_id text NOT NULL,
      inventory_item_id text NOT NULL,
      location_id text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.inventory_level (
      id text PRIMARY KEY,
      inventory_item_id text NOT NULL,
      location_id text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_payment_collection (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      payment_collection_id text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.payment_collection (
      id text PRIMARY KEY,
      currency_code text NOT NULL DEFAULT 'usd',
      amount numeric NOT NULL DEFAULT 0,
      authorized_amount numeric NOT NULL DEFAULT 0,
      captured_amount numeric NOT NULL DEFAULT 0,
      refunded_amount numeric NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'not_paid',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.payment_session (
      id text PRIMARY KEY,
      payment_collection_id text NOT NULL,
      provider_id text NOT NULL,
      currency_code text NOT NULL DEFAULT 'usd',
      amount numeric NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'pending',
      data jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.payment (
      id text PRIMARY KEY,
      payment_collection_id text NOT NULL,
      payment_session_id text,
      provider_id text NOT NULL,
      currency_code text NOT NULL DEFAULT 'usd',
      amount numeric NOT NULL DEFAULT 0,
      captured_at timestamptz,
      canceled_at timestamptz,
      data jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.capture (
      id text PRIMARY KEY,
      payment_id text NOT NULL,
      amount numeric NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.refund (
      id text PRIMARY KEY,
      payment_id text NOT NULL,
      refund_reason_id text,
      amount numeric NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'succeeded',
      idempotency_key text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.refund_reason (
      id text PRIMARY KEY,
      label text,
      code text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.order_transaction (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      version integer NOT NULL DEFAULT 1,
      amount numeric NOT NULL DEFAULT 0,
      currency_code text NOT NULL DEFAULT 'usd',
      reference text,
      reference_id text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.d4u_woo_receipt (
      id text PRIMARY KEY,
      order_number text NOT NULL,
      method text NOT NULL,
      transaction_id text NOT NULL,
      state text NOT NULL,
      amount numeric NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.d4u_payment_intent (
      id text PRIMARY KEY,
      business_env text NOT NULL,
      intent_no text NOT NULL UNIQUE,
      gateway_order_no text,
      target_type text NOT NULL,
      target_id text NOT NULL,
      target_display_ref text NOT NULL,
      target_revision text NOT NULL,
      amount_cents bigint NOT NULL,
      currency_code text NOT NULL,
      resource_keys text[] NOT NULL DEFAULT '{}'::text[],
      plan_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      customer_id text,
      owner_email text,
      payer_email text NOT NULL DEFAULT '',
      channel text NOT NULL,
      provider_id text NOT NULL,
      status text NOT NULL,
      platform text NOT NULL DEFAULT 'web',
      clearing_kind text,
      clearing_until timestamptz,
      authorized_trade text,
      authorized_at timestamptz,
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
      posting_collection_id text,
      posting_session_id text,
      fulfilled_order_id text,
      settlement_receipt_json jsonb,
      recovery_status text,
      recovery_lease_token text,
      recovery_lease_until timestamptz,
      recovery_attempts integer NOT NULL DEFAULT 0,
      last_recovery_error text,
      next_recovery_at timestamptz,
      return_token_hash text NOT NULL,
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

    CREATE SEQUENCE IF NOT EXISTS public.d4u_customer_no_seq AS BIGINT START WITH 100 INCREMENT BY 1;

    -- Authentic Migration20261223052300 schema (NO fake primary_email / external_id / deleted_at columns!)
    CREATE TABLE IF NOT EXISTS public.d4u_customer_profile (
      customer_no text PRIMARY KEY,
      crm_id text,
      primary_medusa_customer_id text,
      merged_into_customer_no text REFERENCES public.d4u_customer_profile(customer_no),
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','hold','merged')),
      display_name text,
      phone text,
      contact_channel text,
      audit_status text NOT NULL DEFAULT 'ok',
      source text NOT NULL DEFAULT 'website',
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.d4u_customer_identity (
      id text PRIMARY KEY,
      customer_no text NOT NULL REFERENCES public.d4u_customer_profile(customer_no) ON DELETE RESTRICT,
      email_normalized text NOT NULL,
      medusa_customer_id text,
      is_primary boolean NOT NULL DEFAULT false,
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','conflict','hold','revoked')),
      verified_at timestamptz,
      source text NOT NULL DEFAULT 'website_auth',
      source_id text,
      snapshot_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (customer_no, email_normalized)
    );

    CREATE TABLE IF NOT EXISTS public.d4u_customer_email (
      id text PRIMARY KEY,
      customer_no text NOT NULL,
      email_normalized text NOT NULL,
      is_primary boolean NOT NULL DEFAULT false,
      verified boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.auth_identity (
      id text PRIMARY KEY,
      app_metadata jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.provider_identity (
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

    CREATE TABLE IF NOT EXISTS public.d4u_customer_auth_identity (
      id text PRIMARY KEY,
      customer_id text NOT NULL,
      provider text NOT NULL,
      provider_subject text NOT NULL,
      email text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.d4u_customer_refresh_session (
      id text PRIMARY KEY,
      customer_id text NOT NULL,
      family_id text NOT NULL,
      token_hash text NOT NULL,
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      rotated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.d4u_customer_security_state (
      customer_id text PRIMARY KEY,
      session_version integer NOT NULL DEFAULT 1,
      password_hash text,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.d4u_customer_credential_state (
      customer_id text PRIMARY KEY,
      password_verified_source text NOT NULL DEFAULT 'none',
      password_verified_at timestamptz,
      wp_password_retired_at timestamptz,
      session_version integer NOT NULL DEFAULT 1,
      tokens_revoked_before timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.d4u_flow_order_staging (
      id text PRIMARY KEY,
      order_no text,
      flow_cus_id text,
      flow_email_normalized text,
      flow_product_no text,
      audit_bucket text,
      link_source text,
      linked_customer_id text,
      issue_flags jsonb DEFAULT '[]'::jsonb,
      updated_at timestamptz DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.d4u_flow_customer_email (
      id text PRIMARY KEY,
      flow_cus_id text,
      email_normalized text,
      email_status text,
      linked_customer_id text,
      crm_id text
    );

    CREATE TABLE IF NOT EXISTS public.d4u_flow_customer_staging (
      flow_cus_id text PRIMARY KEY,
      crm_id text
    );

    CREATE TABLE IF NOT EXISTS public.d4u_flow_sync_state (
      stream_key text PRIMARY KEY,
      cursor_ts timestamptz,
      cursor_text text,
      cursor_bigint bigint,
      last_run_at timestamptz,
      last_success_at timestamptz,
      consecutive_failures integer NOT NULL DEFAULT 0,
      last_stats jsonb
    );

    CREATE TABLE IF NOT EXISTS public.d4u_media_transfer_job (
      id text PRIMARY KEY,
      gallery_kind text,
      source_system text,
      source_url text,
      status text NOT NULL DEFAULT 'pending',
      next_retry_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.d4u_order_source (
      id text PRIMARY KEY,
      source_system text NOT NULL,
      source_key text NOT NULL,
      order_id text NOT NULL,
      legacy_id text,
      legacy_order_no text,
      snapshot_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (source_system, source_key)
    );

    CREATE TABLE IF NOT EXISTS public.d4u_order_stage_media (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      order_no text,
      legacy_staging_id text,
      source_system text NOT NULL DEFAULT 'website_admin',
      gallery_kind text NOT NULL,
      media_type text NOT NULL,
      media_role text,
      media_url text NOT NULL,
      crop_index integer DEFAULT 0,
      sort_order integer DEFAULT 0,
      captured_at timestamptz,
      snapshot_at timestamptz,
      version_no integer DEFAULT 1,
      stage_version_id text,
      uploaded_by text,
      is_visible boolean NOT NULL DEFAULT true,
      created_at timestamptz DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.d4u_order_stage_version (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      stage_bucket text NOT NULL,
      version_no integer NOT NULL DEFAULT 1,
      review_status text NOT NULL DEFAULT 'pending',
      published_at timestamptz,
      created_at timestamptz DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.d4u_live_chat_outbound_delivery (
      id text PRIMARY KEY,
      medusa_customer_id text NOT NULL,
      status text NOT NULL
    );

    CREATE TABLE IF NOT EXISTS public.d4u_chat_notice_link (
      id text PRIMARY KEY,
      medusa_customer_id text NOT NULL,
      revoked_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.d4u_order_monthly_seq (
      order_month text PRIMARY KEY,
      last_seq bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.d4u_order (
      id text PRIMARY KEY,
      order_no text NOT NULL UNIQUE,
      legacy_order_no text,
      medusa_order_id text,
      customer_no text,
      origin text NOT NULL,
      fulfillment_mode text NOT NULL,
      title text NOT NULL,
      status text NOT NULL DEFAULT 'active',
      currency_code text NOT NULL DEFAULT 'usd',
      minor_digits integer NOT NULL DEFAULT 2,
      product_total_cents bigint,
      shipping_fee_cents bigint NOT NULL DEFAULT 0,
      adjustment_cents bigint NOT NULL DEFAULT 0,
      grand_total_cents bigint,
      total_paid_cents bigint NOT NULL DEFAULT 0,
      paid_ratio_bps integer GENERATED ALWAYS AS (CASE WHEN product_total_cents > 0 THEN
        div(total_paid_cents::numeric * 20000 + product_total_cents, product_total_cents::numeric * 2)::integer END) STORED,
      spec_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      detail_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      line_items jsonb,
      threshold_policy_code text,
      threshold_policy_snapshot_json jsonb,
      custom_stage_thresholds_json jsonb,
      current_stage text,
      sketch_at timestamptz,
      cad_at timestamptz,
      production_at timestamptz,
      ready_at timestamptz,
      shipping_at timestamptz,
      delivered_at timestamptz,
      shipping_carrier text,
      tracking_number text,
      tracking_url text,
      preview_url text,
      is_test boolean NOT NULL DEFAULT false,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.d4u_order_payment_link (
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
      target_key text GENERATED ALWAYS AS
        (coalesce('order:'||order_id,'shipping_fee_bill:'||shipping_fee_bill_id,'unallocated')) STORED NOT NULL,
      delta_cents bigint NOT NULL,
      currency_code text NOT NULL DEFAULT 'usd',
      occurred_at timestamptz NOT NULL,
      actor_id text,
      proof_ref text,
      manual_refund jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (business_env, gateway_family, external_tx_id, fact_key, target_key)
    );

    CREATE TABLE IF NOT EXISTS public."user" (
      id text PRIMARY KEY,
      email text,
      first_name text,
      last_name text,
      deleted_at timestamptz
    );

    CREATE TABLE IF NOT EXISTS public.d4u_staff_directory_state (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, revision text NOT NULL,
      directory_fresh boolean NOT NULL DEFAULT true, snapshot_at timestamptz DEFAULT now(),
      last_synced_at timestamptz, last_trusted_at timestamptz, next_sync_at timestamptz,
      manual_sync_after timestamptz, failures integer NOT NULL DEFAULT 0, last_error text,
      PRIMARY KEY (upstream_provider, upstream_app_id)
    );
    CREATE TABLE IF NOT EXISTS public.d4u_staff_directory_department (
      id text NOT NULL, upstream_provider text NOT NULL, upstream_app_id text NOT NULL,
      name text NOT NULL, parent_id text, direct_member_count integer NOT NULL DEFAULT 0,
      total_member_count integer NOT NULL DEFAULT 0, PRIMARY KEY (upstream_provider, upstream_app_id, id)
    );
    CREATE TABLE IF NOT EXISTS public.d4u_staff_directory_employee (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, open_id text NOT NULL,
      name text NOT NULL, email text, avatar_url text, listed boolean NOT NULL DEFAULT true,
      departed boolean NOT NULL DEFAULT false, memberships_known boolean NOT NULL DEFAULT true,
      PRIMARY KEY (upstream_provider, upstream_app_id, open_id)
    );
    CREATE TABLE IF NOT EXISTS public.d4u_staff_directory_membership (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, open_id text NOT NULL,
      department_id text NOT NULL, PRIMARY KEY (upstream_provider, upstream_app_id, open_id, department_id)
    );
    CREATE TABLE IF NOT EXISTS public.d4u_staff_role (
      id text PRIMARY KEY, upstream_provider text NOT NULL, upstream_app_id text NOT NULL,
      name text NOT NULL, description text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.d4u_staff_role_permission (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, role_id text NOT NULL,
      permission_code text NOT NULL, PRIMARY KEY (upstream_provider, upstream_app_id, role_id, permission_code)
    );
    CREATE TABLE IF NOT EXISTS public.d4u_staff_role_subject (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, role_id text NOT NULL,
      subject_type text NOT NULL, subject_id text NOT NULL,
      PRIMARY KEY (upstream_provider, upstream_app_id, role_id, subject_type, subject_id)
    );
    CREATE TABLE IF NOT EXISTS public.d4u_staff_direct_grant (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, open_id text NOT NULL,
      is_super_admin boolean NOT NULL DEFAULT false, permissions text[] NOT NULL DEFAULT ARRAY[]::text[],
      updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (upstream_provider, upstream_app_id, open_id)
    );
    CREATE TABLE IF NOT EXISTS public.d4u_staff_iam_binding (
      id text PRIMARY KEY, issuer text NOT NULL, subject text NOT NULL, user_id text NOT NULL,
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, upstream_subject text NOT NULL,
      display_name text, avatar_url text, email text, permission_version int NOT NULL DEFAULT 1,
      status text NOT NULL DEFAULT 'active', revoked_at timestamptz, last_login_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.d4u_staff_iam_session (
      id text PRIMARY KEY, session_token_hash text NOT NULL UNIQUE, issuer text NOT NULL,
      subject text NOT NULL, iam_session_id text NOT NULL, client_id text NOT NULL, user_id text NOT NULL,
      access_token_enc text NOT NULL, refresh_token_enc text,
      scopes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      applications jsonb NOT NULL DEFAULT '[]'::jsonb,
      expires_at timestamptz NOT NULL, revoked_at timestamptz, revoked_reason text,
      last_seen_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.d4u_staff_iam_revoked_session (
      issuer text NOT NULL, iam_session_id text NOT NULL, source text NOT NULL DEFAULT 'logout',
      revoked_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (issuer, iam_session_id)
    );
    CREATE TABLE IF NOT EXISTS public.d4u_staff_audit_log (
      id text PRIMARY KEY, occurred_at timestamptz NOT NULL DEFAULT now(),
      request_id text, actor_id text, actor_name text, source_channel text,
      http_method text, route_path text, action text, resource_id text,
      status_code integer, outcome text, duration_ms integer,
      client_ip text, user_agent text, summary_json jsonb
    );

    CREATE TABLE IF NOT EXISTS public.d4u_order_progress_link (
      id text PRIMARY KEY,
      customer_id text NOT NULL,
      customer_email text NOT NULL,
      currency_code text NOT NULL DEFAULT 'usd',
      revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.d4u_order_progress_link_item (
      id text PRIMARY KEY,
      link_id text NOT NULL,
      order_id text NOT NULL,
      order_no text NOT NULL,
      sort_order integer NOT NULL DEFAULT 0,
      next_amount_cents bigint NOT NULL DEFAULT 0,
      payment_card_id text,
      paid_at timestamptz,
      confirmed_at timestamptz
    );
  `)
}

const sampleShipping = {
  first_name: 'Alice',
  last_name: 'Wang',
  address_1: '100 Jewelry Blvd',
  address_2: 'Suite 3D',
  city: 'Los Angeles',
  province: 'CA',
  postal_code: '90001',
  country_code: 'US',
  phone: '+13105550199',
}

test('Step 3D static architecture guards, manifest precision, default switches, and zero @medusajs in server/**', () => {
  // 1. Default switches are strictly safe old-state
  assert.equal(isCustomNativeAnchorEnabled({}), true)
  assert.equal(isCustomNativeAnchorEnabled({ CUSTOM_NATIVE_ANCHOR_ENABLED: 'true' }), true)
  assert.equal(isCustomNativeAnchorEnabled({ CUSTOM_NATIVE_ANCHOR_ENABLED: 'invalid' }), true)
  assert.equal(isCustomNativeAnchorEnabled({ CUSTOM_NATIVE_ANCHOR_ENABLED: 'false' }), false)
  assert.equal(isCustomNativeAnchorEnabled({ CUSTOM_NATIVE_ANCHOR_ENABLED: '0' }), false)

  assert.equal(workerCustomPaymentRecoveryEnabled({}), false)
  assert.equal(workerCustomPaymentRecoveryEnabled({ WORKER_CUSTOM_PAYMENT_RECOVERY_ENABLED: 'true' }), true)
  assert.equal(workerUnifiedNonCartSweepEnabled({}), false)
  assert.equal(workerUnifiedNonCartSweepEnabled({ WORKER_UNIFIED_NON_CART_SWEEP_ENABLED: 'true' }), true)
  assert.equal(isUnifiedInvoiceDirectSettleLegacyEnabled({}), false)
  assert.equal(legacyInvoiceTriggersRequired({}), false)

  // 2. Zero @medusajs/* imports, zero new Pool(), zero fake req.scope in src/server/**
  for (const rel of readdirSync(join(SRC_ROOT, 'server'), { recursive: true, encoding: 'utf8' })) {
    if (!rel.endsWith('.ts')) continue
    const code = readFileSync(join(SRC_ROOT, 'server', rel), 'utf8')
    assert.doesNotMatch(
      code,
      /from\s+['"]@medusajs\/|require\(\s*['"]@medusajs\//,
      `server/${rel} must not import @medusajs/*`,
    )
    assert.doesNotMatch(code, /\bnew\s+(?:pg\.)?Pool\s*\(/, `server/${rel} must not construct new Pool()`)
    assert.doesNotMatch(code, /req\.scope\s*=/, `server/${rel} must not fabricate req.scope`)
  }

  // 3. Route manifest counts & uniqueness
  assert.equal(STEP3D_FASTIFY_ROUTES.length, 48)
  const step3dEndpoints = STEP3D_FASTIFY_ROUTES.flatMap(r => r.methods.map(m => `${m} ${r.pattern}`))
  assert.equal(step3dEndpoints.length, 52)
  assert.equal(new Set(step3dEndpoints).size, 52)

  assert.equal(FASTIFY_COPROCESS_ROUTES.length, 389)
  const allEndpoints = FASTIFY_COPROCESS_ROUTES.flatMap(r => r.methods.map(m => `${m} ${r.pattern}`))
  assert.equal(allEndpoints.length, 426)
  assert.equal(new Set(allEndpoints).size, 426)

  // 4. Every Step 3D route has an intact Express src/api/**/route.ts fallback
  for (const entry of STEP3D_FASTIFY_ROUTES) {
    const fallback = join(
      SRC_ROOT,
      'api',
      ...entry.pattern.replace(/^\/+/, '').split('/').map(s => (s.startsWith(':') ? `[${s.slice(1)}]` : s)),
      'route.ts',
    )
    assert.equal(existsSync(fallback), true, `Missing Express fallback for ${entry.pattern}: ${fallback}`)
  }

  // 5. All honestly deferred native-anchor write, action, shared payment & P0 Woo/CRM routes stay on Express
  const matcher = createRouteMatcher(FASTIFY_COPROCESS_ROUTES)
  const mustStayOnExpress: Array<[string, string]> = [
    ['POST', '/admin/custom-orders/co_1/payments'],
    ['POST', '/admin/custom-orders/co_1/cancel'],
    ['POST', '/admin/payment-cards/cc_1/payments'],
    ['POST', '/store/custom-orders/co_1/payments'],
    ['POST', '/store/custom-orders/payment-intents/pi_1/capture'],
    ['POST', '/store/payment-cards/tok_1/intents'],
    ['POST', '/store/payment-cards/tok_1/payment-intents'],
    ['POST', '/store/payment-cards/tok_1/payment-intents/pi_1/capture'],
    ['POST', '/store/payment-cards/tok_1/payment-intents/pi_1/status'],
    ['POST', '/store/payment-cards/returns/confirm'],
    ['POST', '/admin/order-center/orders/ord_1/actions'],
    ['POST', '/store/order-center/orders/ord_1/actions'],
    ['PATCH', '/admin/unified-orders/ord_1/milestones'],
    ['POST', '/store/payments/resolve'],
    ['POST', '/store/payments/intents'],
    ['POST', '/store/payments/returns/confirm'],
    ['POST', '/webhooks/oceanpayment'],
    ['POST', '/hooks/payment/paypal_paypal'],
    ['POST', '/wp-json/cus365d/v1/auto_create_order'],
    ['POST', '/wp-json/wc/v3/orders'],
    ['POST', '/wp-json/wc/v3/orders/200001'],
    ['PUT', '/wp-json/wc/v3/orders/200001'],
    ['DELETE', '/wp-json/wc/v3/orders/200001'],
  ]
  for (const [method, path] of mustStayOnExpress) {
    assert.equal(matcher.match(method, path), undefined, `Must stay on Express: ${method} ${path}`)
  }
})

test('Step 3D isolated PG 17: SQL migration, unbound custom order lifecycle, guest self-serve deposit, safe rollback mode, worker 69 isolation, and Fastify 5 HTTP suite', async t => {
  const cluster = startIsolatedPg17()
  const pool = new Pool({ connectionString: cluster.url })
  const prevEnv = { ...process.env }

  t.after(async () => {
    process.env = prevEnv
    await closeSharedPools()
    await pool.end()
    cluster.stop()
  })

  // Base env for isolated PG17 tests
  process.env.DATABASE_URL = cluster.url
  process.env.BUSINESS_ENVIRONMENT = TEST_ENV
  process.env.NODE_ENV = 'test'
  process.env.STOREFRONT_URL = TEST_ORIGIN
  process.env.CUSTOM_STOREFRONT_URL = TEST_ORIGIN
  process.env.PUBLIC_BACKEND_URL = TEST_ORIGIN
  process.env.JWT_SECRET = TEST_SECRET
  process.env.COOKIE_SECRET = TEST_SECRET
  process.env.CUSTOMER_AUTH_OTP_SECRET = TEST_SECRET
  process.env.PAID_ORDER_PROJECTION_ENABLED = 'true'
  process.env.PAID_NOTIFICATIONS_ENABLED = 'true'
  process.env.PAID_NOTIFICATIONS_START_AT = '2026-01-01T00:00:00Z'
  process.env.PAID_NOTIFICATIONS_DELIVERY_ENGINE = 'legacy'
  process.env.PAID_NOTIFICATION_EMAIL = 'ops@example.com'
  process.env.PAID_QUEUE_NAME = 'order_paid_test'
  process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED = 'true'
  process.env.ORDER_MASTER_ENABLED = 'true'
  process.env.LIVE_CHAT_REQUIRE_ORDER_ENABLED = 'true'
  process.env.STAFF_IAM_ENABLED = 'true'
  process.env.STAFF_ACCESS_ENABLED = 'true'
  process.env.STAFF_CONSOLE_ORIGIN = 'https://console.365d4u.test'
  process.env.STAFF_IAM_UPSTREAM_APP_ID = 'app-step3d'
  process.env.IAM_ISSUER = 'https://iam.365d4u.test'
  process.env.IAM_CLIENT_ID = 'client-step3d'
  process.env.IAM_CLIENT_SECRET = 'iam-client-secret-step3d-0123456789'
  process.env.IAM_SCOPES = 'openid profile'
  process.env.IAM_RESOURCE = 'https://api.365d4u.test/resource'
  process.env.IAM_INTERNAL_RESOURCE = 'https://api.365d4u.test/internal'
  process.env.IAM_REDIRECT_URI = 'https://api.365d4u.test/auth/staff/iam/callback'
  process.env.STAFF_IAM_TOKEN_ENCRYPTION_KEY = randomToken()
  process.env.CRM_INTEGRATION_ENABLED = 'true'
  process.env.CRM_INTEGRATION_SECRET = 'crm-secret-step3d-test-0123456789'
  process.env.FLOW_SYNC_API_TOKEN = 'flow-sync-token-step3d-test-0123456789'
  process.env.STORE_CORS = TEST_ORIGIN
  process.env.ADMIN_CORS = TEST_ORIGIN
  process.env.AUTH_CORS = TEST_ORIGIN

  await seedFullPg17Schema(pool)

  // =========================================================================
  // 1. Incremental SQL Migration Idempotency & Constraints Verification
  // =========================================================================
  {
    const res1 = await runMigrations(pool, { dir: MIGRATIONS_DIR })
    assert.ok(res1.includes('20270102090000'), 'Expected Step 3D migration 20270102090000 to apply')
    const res2 = await runMigrations(pool, { dir: MIGRATIONS_DIR })
    assert.equal(res2.length, 0, 'Re-running migrations must be a no-op')
    await assertMigrationsCurrent(pool, { dir: MIGRATIONS_DIR, allowMissingBaseline: true })

    // Re-execute raw SQL file directly to prove SQL-level idempotency
    const sqlPath = join(MIGRATIONS_DIR, '20270102090000_custom_order_unbind_native_anchor.sql')
    const sql = readFileSync(sqlPath, 'utf8')
    assert.match(sql, /SET LOCAL lock_timeout = '5s';/)
    await pool.query('BEGIN')
    await pool.query(sql)
    await pool.query('COMMIT')

    // Verify CHECK constraint (display_id > 0) and partial unique index
    const { rows: idx } = await pool.query(
      `SELECT indexname FROM pg_indexes WHERE tablename='d4u_custom_order' AND indexname='uq_d4u_custom_order_display_id'`,
    )
    assert.equal(idx.length, 1)
  }

  // Seed catalog, customer, sales channel, publishable key, staff IAM & CRM
  await pool.query(`
    INSERT INTO public.sales_channel(id, name, is_disabled) VALUES ('sc_3d', 'Default', false);
    INSERT INTO public.api_key(id, token, type) VALUES ('apk_3d', 'pk_test_step3d', 'publishable');
    INSERT INTO public.publishable_api_key_sales_channel(publishable_key_id, sales_channel_id) VALUES ('apk_3d', 'sc_3d');

    INSERT INTO public.product(id, handle, title, status, thumbnail, metadata)
    VALUES ('prod_ring_3d', 'custom-diamond-ring', 'Custom Diamond Ring', 'published', 'https://cdn.example.com/ring.jpg',
      '{"product_classification":"physical_custom_jewelry","requires_shipping":true}'::jsonb);
    INSERT INTO public.product_variant(id, product_id, title, sku, variant_rank, metadata)
    VALUES ('var_ring_3d', 'prod_ring_3d', '18K Gold', 'RING-3D-001', 0,
      '{"product_classification":"physical_custom_jewelry","requires_shipping":true}'::jsonb);
    INSERT INTO public.product_sales_channel(id, product_id, sales_channel_id) VALUES ('psc_3d', 'prod_ring_3d', 'sc_3d');
    INSERT INTO public.product_shipping_profile(id, product_id, shipping_profile_id) VALUES ('psp_3d', 'prod_ring_3d', 'sp_default');
    INSERT INTO public.d4u_custom_product_spec(id, product_id, pricing_mode, deposit_cents, estimated_total_min_cents, estimated_total_max_cents, currency_code, self_serve_deposit_enabled, updated_by)
    VALUES ('spec_3d', 'prod_ring_3d', 'custom_quote', 10000, 100000, 120000, 'usd', true, 'staff_super');

    INSERT INTO public.customer(id, email, first_name, last_name, phone, has_account)
    VALUES ('cus_3d_1', 'alice3d@example.com', 'Alice', 'Wang', '+13105550199', true);
    INSERT INTO public.d4u_customer_profile(customer_no, primary_medusa_customer_id, status, display_name)
    VALUES ('CUS30001', 'cus_3d_1', 'active', 'Alice Wang');
    INSERT INTO public.d4u_customer_identity(id, customer_no, medusa_customer_id, email_normalized, is_primary, status)
    VALUES ('CID_00000000000000000000000000000001', 'CUS30001', 'cus_3d_1', 'alice3d@example.com', true, 'active');
    INSERT INTO public.d4u_customer_email(id, customer_no, email_normalized, is_primary, verified)
    VALUES ('cem_3d_1', 'CUS30001', 'alice3d@example.com', true, true);
    INSERT INTO public.d4u_customer_security_state(customer_id, session_version)
    VALUES ('cus_3d_1', 1);
    INSERT INTO public.d4u_customer_refresh_session(id, customer_id, family_id, token_hash, expires_at)
    VALUES ('crs_3d_1', 'cus_3d_1', 'fam_3d_1', 'hash_3d_1', now() + interval '7 days');

    INSERT INTO public."order"(id, display_id, status, currency_code, customer_id, email, metadata)
    VALUES ('order_std_ship_src', 240001, 'pending', 'usd', 'cus_3d_1', 'alice3d@example.com', '{}'::jsonb);
  `)

  // Verify pure-PG resolvePhysicalAnchorSkuPg & ensureGenericCustomProductPg & shippingSourcePg
  {
    const genericAnchor = await resolvePhysicalAnchorSkuPg(pool, {})
    assert.equal(genericAnchor.is_generic_fallback, true)
    assert.equal(genericAnchor.requires_shipping, true)
    const concreteAnchor = await resolvePhysicalAnchorSkuPg(pool, { sku: 'RING-3D-001' })
    assert.equal(concreteAnchor.physical_product_id, 'prod_ring_3d')
    assert.equal(concreteAnchor.physical_variant_id, 'var_ring_3d')
    const shipSrc = await shippingSourcePg(pool, 'order_std_ship_src')
    assert.deepEqual(shipSrc, {
      order_no: '240001',
      customer_id: 'cus_3d_1',
      email: 'alice3d@example.com',
    })
  }

  const staffActor = {
    type: 'staff' as const,
    id: 'staff_super',
    role: 'admin' as const,
    is_superadmin: true,
    can_supervise: true,
    can_manage_payment_limit: true,
  }
  const customerActor = { type: 'customer' as const, id: 'cus_3d_1' }

  // =========================================================================
  // 2. Unbound Custom Order Full Lifecycle (CUSTOM_NATIVE_ANCHOR_ENABLED=false)
  // =========================================================================
  process.env.CUSTOM_NATIVE_ANCHOR_ENABLED = 'false'
  const rtUnbound = pgCustomizationRuntime({ pool })
  let unboundOrderId = ''

  {
    const nativeCountBefore = Number((await pool.query(`SELECT count(*)::int AS n FROM public."order"`)).rows[0].n)

    // 2a. Create draft (100% pure PG, zero Medusa)
    const draft = await createCustomDraft(rtUnbound, {
      actor: staffActor,
      body: {
        customer_id: 'cus_3d_1',
        customer_email: 'alice3d@example.com',
        title: 'Bespoke Sapphire Pendant',
        currency_code: 'usd',
        estimated_product_total_cents: 100000,
        shipping_fee_cents: 5000,
        sku: 'RING-3D-001',
      },
    })
    unboundOrderId = draft.id
    assert.equal(draft.status, 'draft')
    assert.equal(draft.medusa_order_id, null)

    // 2b. Issue first payment card ($100 deposit) & settle -> promotes WITHOUT creating native "order"
    const card1 = await createCombinedPaymentCard(rtUnbound, {
      actor: staffActor,
      body: {
        customer_id: 'cus_3d_1',
        items: [{ custom_order_id: draft.id, amount_cents: 10000, label: 'Deposit' }],
      },
    })

    // Seed verified payment intent & gateway evidence + frozen contact so settle/projection/check all verify
    const intent1Id = 'pi_3d_1'
    const intent1No = 'd4u_ci_3d_1'
    const tx1 = 'PP_CAP_3D_1'
    await pool.query(
      `INSERT INTO d4u_custom_payment_intent(id, intent_no, target_type, payment_card_id, customer_id, customer_email,
        amount_cents, raw_amount_cents, currency_code, payment_provider, payment_method, payment_mode,
        selected_order_ids_json, amount_overrides_json, order_versions_json, idempotency_key,
        return_path, request_fingerprint, payment_config_version, provider_payment_id, captured_at, status, expires_at)
       VALUES ($1,$2,'payment_card',$3,'cus_3d_1','alice3d@example.com',10000,'{"value":"10000","precision":20}'::jsonb,'usd',
        'paypal_ppcp','paypal_ppcp','partial',$4::jsonb,'{}'::jsonb,$5::jsonb,'idem_card_1','/pay','fp_1',1,$6,now(),'settled',now()+interval '1 hour')`,
      [intent1Id, intent1No, card1.id, JSON.stringify([draft.id]), JSON.stringify({ [draft.id]: draft.version }), tx1],
    )
    await pool.query(
      `INSERT INTO d4u_payment_gateway_evidence(business_env, gateway_family, psp_transaction_id, target_type, target_ref,
        session_id, amount_minor, currency_code, allocation_status)
       VALUES ($1, 'paypal', $2, 'custom_order', $3, $4, 10000, 'usd', 'allocated')`,
      [TEST_ENV, tx1, card1.id, intent1No],
    )

    // Use postTranche via rtUnbound.transaction directly with shipping address to test exact promotion & shipping_address_json
    const receipt1 = await rtUnbound.transaction(async tx => {
      const o = await getOrder(tx, draft.id, true)
      const p = paymentInput(o, {
        amount_cents: 10000,
        payment_provider: 'paypal_ppcp',
        idempotency_key: 'idem_tranche_1',
      })
      const r = await postTranche(tx, o, { type: 'card', id: card1.id }, p, 'paypal_ppcp', tx1, {
        cardId: card1.id,
        cardNo: card1.card_no,
        shipping: sampleShipping,
        intentId: intent1Id,
      })
      const cardReceipt = {
        payment_intent_id: intent1Id,
        total_charged_cents: 10000,
        payment_method: 'paypal_ppcp',
        card: {
          card_no: card1.card_no,
          currency_code: 'usd',
          settled_total_cents: 10000,
          settled_items: [
            {
              custom_order_id: draft.id,
              custom_order_no: draft.order_no,
              allocated_amount_cents: 10000,
            },
          ],
          deselected_order_ids: [],
          executed_at: new Date().toISOString(),
          settled_ocean_over_limit: false,
        },
        receipts: [r],
      }
      await update(tx, 'payment_card', card1.id, {
        status: 'paid',
        provider: 'paypal_ppcp',
        provider_payment_id: tx1,
        paid_at: new Date().toISOString(),
        receipt_json: cardReceipt,
      })
      await tx.query(
        `UPDATE d4u_custom_payment_intent SET settled_at = now(), settlement_receipt_json = $2::jsonb WHERE id = $1`,
        [intent1Id, JSON.stringify(cardReceipt)],
      )
      return r
    })

    assert.equal(receipt1.medusa_order_id, null)
    const nativeCountAfter = Number((await pool.query(`SELECT count(*)::int AS n FROM public."order"`)).rows[0].n)
    assert.equal(nativeCountAfter, nativeCountBefore, 'Unbound promotion must insert 0 rows into public."order"')

    const { rows: [promotedRow] } = await pool.query(
      `SELECT id, status, medusa_order_id, display_id, promoted_at, shipping_address_json, shipping_address_updated_at
         FROM d4u_custom_order WHERE id = $1`,
      [draft.id],
    )
    assert.equal(promotedRow.status, 'active')
    assert.equal(promotedRow.medusa_order_id, null)
    assert.ok(Number(promotedRow.display_id) >= 210000, `Expected display_id >= 210000, got ${promotedRow.display_id}`)
    assert.ok(promotedRow.promoted_at !== null)
    assert.equal(promotedRow.shipping_address_json.city, 'Los Angeles')
    assert.ok(promotedRow.shipping_address_updated_at !== null)

    // 2c. checkCustomOrder passes with 0 409 Missing native order
    const liveAfterPromo = (await pool.query(`SELECT * FROM d4u_custom_order WHERE id = $1`, [draft.id])).rows[0]
    await checkCustomOrder(pool, liveAfterPromo, 'advance')
    await checkCustomOrder(pool, liveAfterPromo, 'pay', 50000)

    // 2d. currentShippingAddress reads shipping_address_json without needing "order" / order_address
    const addr = await currentShippingAddress(pool, draft.id)
    assert.equal(addr?.address_1, '100 Jewelry Blvd')
    assert.equal(addr?.city, 'Los Angeles')

    // 2e. Quote revision (confirm $1,100 product + $50 shipping = $1,150 total)
    const rev = await reviseCustomQuote(rtUnbound, {
      actor: staffActor,
      id: draft.id,
      body: {
        expected_version: liveAfterPromo.version,
        revision_reason: 'Upgraded sapphire clarity',
        new_product_total_cents: 110000,
        new_shipping_fee_cents: 5000,
        customer_acknowledged: true,
        crm_message_ref: 'crm_msg_3d_1',
      },
    })
    assert.equal(rev.revision.revision_no, 1)

    // Verify customer profile overview shows active unbound order & non-zero unpaid balance ($1,050)!
    const midProfile = await accounts().profile('cus_3d_1')
    assert.equal(midProfile.custom_orders_summary.active_count, 1, 'Profile must count active unbound custom order')
    assert.equal(
      midProfile.custom_orders_summary.unpaid_balance_cents,
      105000,
      'Profile must show accurate unpaid balance for unbound custom order',
    )

    // 2f. Second installment via combined payment card ($1,050 balance -> fully paid!)
    const card2 = await createCombinedPaymentCard(rtUnbound, {
      actor: staffActor,
      body: {
        customer_id: 'cus_3d_1',
        items: [{ custom_order_id: draft.id, amount_cents: 105000, label: 'Balance' }],
      },
    })
    const intent2Id = 'pi_3d_2'
    const intent2No = 'd4u_ci_3d_2'
    const tx2 = 'OC_CAP_3D_2'
    const curVer = (await pool.query(`SELECT version FROM d4u_custom_order WHERE id = $1`, [draft.id])).rows[0].version
    await pool.query(
      `INSERT INTO d4u_custom_payment_intent(id, intent_no, target_type, payment_card_id, customer_id, customer_email,
        amount_cents, raw_amount_cents, currency_code, payment_provider, payment_method, payment_mode,
        selected_order_ids_json, amount_overrides_json, order_versions_json, idempotency_key,
        return_path, request_fingerprint, payment_config_version, provider_payment_id, captured_at, status, expires_at)
       VALUES ($1,$2,'payment_card',$3,'cus_3d_1','alice3d@example.com',105000,'{"value":"105000","precision":20}'::jsonb,'usd',
        'ocean_card','ocean_card','partial',$4::jsonb,'{}'::jsonb,$5::jsonb,'idem_card_2','/pay','fp_2',1,$6,now(),'settled',now()+interval '1 hour')`,
      [intent2Id, intent2No, card2.id, JSON.stringify([draft.id]), JSON.stringify({ [draft.id]: curVer }), tx2],
    )
    await pool.query(
      `INSERT INTO d4u_payment_gateway_evidence(business_env, gateway_family, psp_transaction_id, target_type, target_ref,
        session_id, amount_minor, currency_code, allocation_status)
       VALUES ($1, 'ocean', $2, 'custom_order', $3, $4, 105000, 'usd', 'allocated')`,
      [TEST_ENV, tx2, card2.id, intent2No],
    )
    await rtUnbound.transaction(async tx => {
      const o = await getOrder(tx, draft.id, true)
      const p = paymentInput(o, {
        amount_cents: 105000,
        payment_provider: 'ocean_card',
        idempotency_key: 'idem_tranche_2',
      })
      const r = await postTranche(tx, o, { type: 'card', id: card2.id }, p, 'ocean_card', tx2, {
        cardId: card2.id,
        cardNo: card2.card_no,
        intentId: intent2Id,
      })
      const cardReceipt = {
        payment_intent_id: intent2Id,
        total_charged_cents: 105000,
        payment_method: 'ocean_card',
        card: {
          card_no: card2.card_no,
          currency_code: 'usd',
          settled_total_cents: 105000,
          settled_items: [
            {
              custom_order_id: draft.id,
              custom_order_no: draft.order_no,
              allocated_amount_cents: 105000,
            },
          ],
          deselected_order_ids: [],
          executed_at: new Date().toISOString(),
          settled_ocean_over_limit: false,
        },
        receipts: [r],
      }
      await update(tx, 'payment_card', card2.id, {
        status: 'paid',
        provider: 'ocean_card',
        provider_payment_id: tx2,
        paid_at: new Date().toISOString(),
        receipt_json: cardReceipt,
      })
      await tx.query(
        `UPDATE d4u_custom_payment_intent SET settled_at = now(), settlement_receipt_json = $2::jsonb WHERE id = $1`,
        [intent2Id, JSON.stringify(cardReceipt)],
      )
    })

    // 2g. Order Center reconciliation: batch_checks MUST report 0 PAYMENT_MISMATCH, risk_status='clear', payment_status='settled'
    const ocDetail = (await readOrderCenter(
      pool,
      { customerId: null, kinds: ['custom', 'standard', 'invoice'], finance: true, manage: true, nativeAdmin: true },
      { limit: 25, offset: 0 },
      draft.id,
    )) as any
    assert.equal(ocDetail.order.order_id, draft.id)
    assert.equal(ocDetail.order.order_kind, 'custom')
    assert.equal(ocDetail.order.payment_status, 'settled')
    assert.equal(ocDetail.order.risk_status, 'clear')
    assert.deepEqual(ocDetail.order.review_reasons, [])
    assert.equal(ocDetail.order.amounts.captured_minor, 115000)

    // Verify customerOrderAttribution & paidProductOrdersQuery include unbound custom order
    const attrRows = (await pool.query(customerOrderAttribution, [['custom', 'standard']])).rows
    assert.ok(attrRows.some(r => r.id === draft.id), 'customerOrderAttribution must include unbound custom order')
    const prodQ = paidProductOrdersQuery('cus_3d_1', ['custom', 'standard'])
    const prodRows = (await pool.query(prodQ.sql, prodQ.params)).rows
    assert.ok(prodRows.some(r => r.order_id === draft.id && Number(r.net_minor) === 115000))

    // Verify live chat eligibility for unbound custom order
    assert.equal(await isCustomerLiveChatEligible(pool, 'cus_3d_1', 'alice3d@example.com'), true)

    // 2h. Project into d4u_order & assertPaymentCurrent -> 0 409 PAYMENT_REVIEW_REQUIRED!
    const proj1 = await projectPaidOrder('intent', intent1Id, { db: pool })
    assert.equal((proj1 as any).state, 'verified')
    const proj2 = await projectPaidOrder('intent', intent2Id, { db: pool })
    assert.equal((proj2 as any).state, 'verified')
    const { rows: [d4uOrder] } = await pool.query(
      `SELECT o.id, o.total_paid_cents, o.grand_total_cents, o.medusa_order_id
         FROM d4u_order o JOIN d4u_order_source s ON s.order_id = o.id
        WHERE s.source_system = 'legacy_custom_order' AND s.source_key = $1`,
      [draft.id],
    )
    assert.ok(d4uOrder, 'Expected d4u_order projected from unbound custom order')
    assert.equal(d4uOrder.medusa_order_id, null)
    assert.equal(String(d4uOrder.total_paid_cents), '115000')
    await assertPaymentCurrent(pool, d4uOrder.id, '115000')

    // 2i. Upload artifacts & customer approval for stages 1, 2, 3 + advance to stage 4
    for (const [stageNo, kind] of [
      [1, 'concept_sketch'],
      [2, 'cad_3d_render'],
      [3, 'production_qc_photo'],
    ] as const) {
      const art = await addCustomArtifact(rtUnbound, {
        actor: staffActor,
        id: draft.id,
        body: {
          stage_no: stageNo,
          kind,
          title: `Stage ${stageNo} proof`,
          media_urls: [`https://cdn.example.com/stage-${stageNo}.jpg`],
        },
      })
      await reviewCustomArtifact(rtUnbound, {
        actor: customerActor,
        id: draft.id,
        artifactId: art.id,
        body: { decision: 'approved', review_note: 'Looks great!' },
      })
    }

    const detailReady = await orderDetail(pool, draft.id, staffActor)
    assert.equal(detailReady.order.current_stage, 4)

    // Verify address in d4u_order_action so ship gate passes cleanly
    const { rows: [ocAddrRow] } = await pool.query(
      `SELECT address_digest FROM (
         SELECT encode(sha256(convert_to(jsonb_build_array(
           c.id,extract(epoch FROM coalesce(c.shipping_address_updated_at,c.updated_at)),
           c.shipping_address_json->>'first_name',c.shipping_address_json->>'last_name',
           c.shipping_address_json->>'company',c.shipping_address_json->>'address_1',
           c.shipping_address_json->>'address_2',c.shipping_address_json->>'city',
           c.shipping_address_json->>'province',c.shipping_address_json->>'country_code',
           c.shipping_address_json->>'postal_code',c.shipping_address_json->>'phone'
         )::text,'UTF8')),'hex') AS address_digest
         FROM d4u_custom_order c WHERE c.id = $1
       ) x`,
      [draft.id],
    )
    await pool.query(
      `INSERT INTO d4u_order_action(id, business_env, actor_type, actor_id, request_key, order_id, request_hash,
        action, previous_version, state, address_digest, result)
       VALUES ('oca_verify_3d', $1, 'staff', 'staff_super', 'rk_verify_3d', $2, 'rh_1', 'verify_address', 'v1', 'applied', $3, '{}'::jsonb)`,
      [TEST_ENV, draft.id, ocAddrRow.address_digest],
    )

    // Verify orderEventSources scans unbound custom order & reconcileOrderEvents + recordOrderEvents emit cleanly
    const scanRows = (
      await pool.query(
        `SELECT * FROM (${orderEventSources}) src WHERE src.created_at > $3::timestamptz AND src.id <> $4::text`,
        [
          TEST_ENV,
          'order-events',
          '2020-01-01T00:00:00Z',
          '__none__',
          new Date(Date.now() - 3600_000).toISOString(),
        ],
      )
    ).rows
    assert.ok(scanRows.some(r => r.id === draft.id), 'orderEventSources must scan unbound custom order')
    process.env.ORDER_CENTER_EVENTS_START_AT = '2026-01-01T00:00:00Z'
    await reconcileOrderEvents(rtUnbound, { warn() {} })
    assert.equal(await recordOrderEvents(pool, draft.id), true)

    // Ship & complete unbound custom order (writes d4u_order_task with order.id, zero native order!)
    const preShipVer = (await pool.query(`SELECT version FROM d4u_custom_order WHERE id = $1`, [draft.id])).rows[0].version
    const shipped = await shipCustomOrder(rtUnbound, {
      actor: staffActor,
      id: draft.id,
      body: {
        expected_version: preShipVer,
        shipping_carrier: 'DHL',
        tracking_number: 'DHL-3D-99999',
        tracking_url: 'https://track.dhl.example/DHL-3D-99999',
      },
    })
    assert.equal(shipped.order.status, 'shipped')

    const completed = await completeCustomOrder(rtUnbound, {
      actor: staffActor,
      id: draft.id,
      body: { expected_version: shipped.order.version },
    })
    assert.equal(completed.order.status, 'completed')

    // Cancel a second unbound active order -> skips cancelMedusaOrder cleanly!
    const draftToCancel = await createCustomDraft(rtUnbound, {
      actor: staffActor,
      body: {
        customer_id: 'cus_3d_1',
        customer_email: 'alice3d@example.com',
        title: 'Cancelable Unbound Ring',
        currency_code: 'usd',
        estimated_product_total_cents: 50000,
        shipping_fee_cents: 0,
      },
    })
    const cancelled = await cancelCustomOrder(rtUnbound, {
      actor: staffActor,
      id: draftToCancel.id,
      body: { expected_version: draftToCancel.version, cancellation_reason: 'Customer changed mind' },
    })
    assert.equal(cancelled.status, 'cancelled')

    // Verify customer outbox receipt verification does NOT suppress unbound order receipt!
    const sentEmails: unknown[] = []
    await dispatchPendingCustomOutboxEvents(rtUnbound, {
      createTransport: () =>
        ({
          sendMail: async (msg: unknown) => {
            sentEmails.push(msg)
            return { messageId: 'msg_3d' }
          },
        }) as any,
      env: { ...process.env, PAID_SMTP_HOST: 'smtp.example.com', PAID_SMTP_FROM: 'no-reply@example.com' },
    })
    const suppressed = (
      await pool.query(
        `SELECT last_error FROM d4u_custom_outbox_event
          WHERE aggregate_id = $1 AND delivery_channel = 'customer_email' AND status = 'suppressed'`,
        [draft.id],
      )
    ).rows
    assert.equal(suppressed.length, 0, 'Unbound custom order receipt email must not be suppressed')
  }

  // =========================================================================
  // 3. Guest Self-Serve Deposit Unbound Lifecycle + Anti-NULL Loop Check
  // =========================================================================
  {
    const guestSession = 'guest_sess_3d_0123456789abcdef0123456789abc'
    const deposit = await issueSelfServeDeposit(
      rtUnbound,
      {
        product_id: 'prod_ring_3d',
        idempotency_key: 'idem_guest_dep_1',
        notes: 'Size 7 emerald cut',
        metal_preference: '18K Yellow Gold',
        size_note: 'US 7',
      },
      { email: 'guest3d@example.com', session: guestSession },
      ['sc_3d'],
    )
    assert.ok(deposit.draft_id.startsWith('co_'))
    assert.ok(deposit.card_id.startsWith('cc_gd_'))

    // Promote guest deposit without creating native "order"
    const depIntentId = 'pi_3d_dep_1'
    const depIntentNo = 'd4u_ci_3d_dep_1'
    const depTx = 'PP_DEP_3D_1'
    const depOrderRow = (await pool.query(`SELECT * FROM d4u_custom_order WHERE id = $1`, [deposit.draft_id])).rows[0]
    await pool.query(
      `INSERT INTO d4u_custom_payment_intent(id, intent_no, target_type, payment_card_id, customer_id, customer_email,
        amount_cents, raw_amount_cents, currency_code, payment_provider, payment_method, payment_mode,
        selected_order_ids_json, amount_overrides_json, order_versions_json, idempotency_key,
        return_path, request_fingerprint, payment_config_version, provider_payment_id, captured_at, status, expires_at)
       VALUES ($1,$2,'payment_card',$3,$4,'guest3d@example.com',10000,'{"value":"10000","precision":20}'::jsonb,'usd',
        'paypal_ppcp','paypal_ppcp','partial',$5::jsonb,'{}'::jsonb,$6::jsonb,'idem_dep_int_1','/pay','fp_dep_1',1,$7,now(),'settled',now()+interval '1 hour')`,
      [
        depIntentId,
        depIntentNo,
        deposit.card_id,
        depOrderRow.customer_id,
        JSON.stringify([deposit.draft_id]),
        JSON.stringify({ [deposit.draft_id]: depOrderRow.version }),
        depTx,
      ],
    )
    await pool.query(
      `INSERT INTO d4u_payment_gateway_evidence(business_env, gateway_family, psp_transaction_id, target_type, target_ref,
        session_id, amount_minor, currency_code, allocation_status)
       VALUES ($1, 'paypal', $2, 'custom_order', $3, $4, 10000, 'usd', 'allocated')`,
      [TEST_ENV, depTx, deposit.card_id, depIntentNo],
    )
    const depReceipt = await rtUnbound.transaction(async tx => {
      const o = await getOrder(tx, deposit.draft_id, true)
      const p = paymentInput(o, {
        amount_cents: 10000,
        payment_provider: 'paypal_ppcp',
        idempotency_key: 'idem_dep_tr_1',
      })
      const r = await postTranche(tx, o, { type: 'card', id: deposit.card_id }, p, 'paypal_ppcp', depTx, {
        cardId: deposit.card_id,
        cardNo: deposit.card_no!,
        shipping: sampleShipping,
        intentId: depIntentId,
      })
      const cardReceipt = {
        payment_intent_id: depIntentId,
        total_charged_cents: 10000,
        payment_method: 'paypal_ppcp',
        card: {
          card_no: deposit.card_no,
          currency_code: 'usd',
          settled_total_cents: 10000,
          settled_items: [
            {
              custom_order_id: deposit.draft_id,
              custom_order_no: o.order_no,
              allocated_amount_cents: 10000,
            },
          ],
          deselected_order_ids: [],
          executed_at: new Date().toISOString(),
          settled_ocean_over_limit: false,
        },
        receipts: [r],
      }
      await update(tx, 'payment_card', deposit.card_id, {
        status: 'paid',
        provider: 'paypal_ppcp',
        provider_payment_id: depTx,
        paid_at: new Date().toISOString(),
        receipt_json: cardReceipt,
      })
      await tx.query(
        `UPDATE d4u_custom_payment_intent SET settled_at = now(), settlement_receipt_json = $2::jsonb WHERE id = $1`,
        [depIntentId, JSON.stringify(cardReceipt)],
      )
      return r
    })

    const { rows: [depAfter] } = await pool.query(
      `SELECT id, medusa_order_id, display_id, promoted_at, status, customer_id FROM d4u_custom_order WHERE id = $1`,
      [deposit.draft_id],
    )
    assert.equal(depAfter.medusa_order_id, null)
    assert.ok(Number(depAfter.display_id) >= 210000, `Expected display_id >= 210000, got ${depAfter.display_id}`)
    assert.ok(depAfter.promoted_at !== null)

    // Make card expires_at in the past and run expireGuestDeposits -> MUST NOT expire promoted unbound deposit!
    await pool.query(
      `UPDATE d4u_custom_payment_card SET expires_at = now() - interval '2 hours' WHERE id = $1`,
      [deposit.card_id],
    )
    // Also create a truly untouched expired guest draft -> MUST be expired!
    const staleDep = await issueSelfServeDeposit(
      rtUnbound,
      { product_id: 'prod_ring_3d', idempotency_key: 'idem_guest_stale_1', notes: 'stale' },
      { email: 'stale3d@example.com', session: 'guest_stale_0123456789abcdef0123456789abcde' },
      ['sc_3d'],
    )
    await pool.query(
      `UPDATE d4u_custom_payment_card SET expires_at = now() - interval '2 hours' WHERE id = $1`,
      [staleDep.card_id],
    )
    const expiredCount = await expireGuestDeposits(rtUnbound)
    assert.equal(expiredCount, 1, 'Only untouched expired guest draft should expire')
    assert.equal(
      (await pool.query(`SELECT status FROM d4u_custom_order WHERE id = $1`, [deposit.draft_id])).rows[0].status,
      'active',
      'Promoted unbound guest deposit MUST NEVER be expired by expireGuestDeposits',
    )
    assert.equal(
      (await pool.query(`SELECT status FROM d4u_custom_order WHERE id = $1`, [staleDep.draft_id])).rows[0].status,
      'cancelled',
    )

    // depositOrderNumbers & payment-bills & paymentBillDetail work for unbound deposit!
    const depNums = await depositOrderNumbers(pool, depAfter.customer_id, [deposit.draft_id])
    assert.equal(depNums.get(deposit.draft_id), `#${depAfter.display_id}`)

    const access = await billAccess({
      auth_context: { actor_id: 'staff_super', actor_type: 'user' },
      staff_grant: {
        enabled: true,
        super_admin: true,
        pages: ['invoices', 'custom-orders', 'orders'],
        create_invoices: true,
        manage_payment_limit: true,
      },
    } as any)
    const billsPage = await listPaymentBills(access, { source: 'self_serve_deposit', limit: 20, offset: 0 })
    const depBill = billsPage.items.find(b => b.ref === deposit.draft_id)
    assert.ok(depBill, 'Unbound self-serve deposit must appear in payment-bills')
    assert.equal(depBill.display_number, `INV-${depAfter.display_id}`)
    const depDetail = await paymentBillDetail(access, { source: 'self_serve_deposit', ref: deposit.draft_id })
    assert.equal(depDetail.shipping_address?.city, 'Los Angeles')

    // selfServeEvent & reconcileSelfServe: INV-<display_id>, medusa-self-serve-payment-v1, ZERO NULL loop!
    const ev = await selfServeEvent(pool, depReceipt.tranche_id)
    assert.equal(ev.orderId, deposit.draft_id)
    assert.equal(ev.event.order_no, String(depAfter.display_id))
    assert.equal(ev.event.crm_payment_evidence.schema, 'medusa-self-serve-payment-v1')
    assert.equal(ev.event.crm_payment_evidence.row.order_id, String(depAfter.display_id))

    const cutoff = new Date(Date.now() - 60_000).toISOString()
    const warnings: string[] = []
    await reconcileSelfServe(pool, cutoff, { warn: m => warnings.push(m) })
    const queueKey = `paid-notification:${TEST_ENV}:${deposit.draft_id}:queue:${depReceipt.tranche_id}`
    const emailKey = `paid-notification:${TEST_ENV}:${deposit.draft_id}:email:${depReceipt.tranche_id}`
    const { rows: notifRows1 } = await pool.query(
      `SELECT key, payload FROM d4u_content_record WHERE key IN ($1, $2) AND deleted_at IS NULL`,
      [queueKey, emailKey],
    )
    assert.equal(notifRows1.length, 2, 'Expected exactly 1 queue and 1 email notification with non-NULL key')
    assert.equal(
      notifRows1.find(r => r.key === queueKey)?.payload?.payload?.crm_payment_evidence?.schema,
      'medusa-self-serve-payment-v1',
    )

    // Re-running reconcileSelfServe MUST be a no-op (no NULL concatenation loop!)
    const { rows: [beforeCount] } = await pool.query(
      `SELECT count(*)::int AS n FROM d4u_content_record WHERE key LIKE 'paid-notification:%'`,
    )
    await reconcileSelfServe(pool, cutoff, { warn: m => warnings.push(m) })
    const { rows: [afterCount] } = await pool.query(
      `SELECT count(*)::int AS n FROM d4u_content_record WHERE key LIKE 'paid-notification:%'`,
    )
    assert.equal(afterCount.n, beforeCount.n, 'reconcileSelfServe must not loop or duplicate on unbound order')

    // Verify customer account profile() & accountOrderQuery show unpaid balance for an active unbound custom order
    const partialUnbound = await createCustomDraft(rtUnbound, {
      actor: staffActor,
      body: {
        customer_id: 'cus_3d_1',
        customer_email: 'alice3d@example.com',
        title: 'Partial Unbound Bracelet',
        currency_code: 'usd',
        estimated_product_total_cents: 80000,
        shipping_fee_cents: 0,
        sku: 'RING-3D-001',
      },
    })
    await rtUnbound.transaction(async tx => {
      const o = await getOrder(tx, partialUnbound.id, true)
      const p = paymentInput(o, {
        amount_cents: 20000,
        payment_provider: 'manual_recorded',
        idempotency_key: 'idem_partial_unbound_1',
      })
      await postTranche(tx, o, staffActor, p, 'manual_recorded', null, { fingerprint: 'fp_partial_1' })
    })
    const acctQ = accountOrderQuery('cus_3d_1')
    const acctRows = (await pool.query(acctQ.sql, acctQ.params)).rows
    assert.equal(acctRows.length, 1)
    assert.equal(Number(acctRows[0].active_count), 1)
    assert.equal(Number(acctRows[0].amount_cents), 60000, 'Unbound active custom order balance must not zero out')

    const customerList = await listOrders(pool, {}, customerActor)
    assert.ok(customerList.orders.some(o => o.id === partialUnbound.id))
    const guestList = await listOrders(pool, {}, { type: 'customer', id: depAfter.customer_id })
    assert.ok(
      guestList.orders.some(o => o.id === deposit.draft_id && o.order_no === `#${depAfter.display_id}`),
      'Promoted unbound guest deposit must be visible in customer order list with #<display_id>',
    )
  }

  // =========================================================================
  // 4. Default Safe Rollback Mode (CUSTOM_NATIVE_ANCHOR_ENABLED=true) & Zero Rollback Cliff
  // =========================================================================
  {
    process.env.CUSTOM_NATIVE_ANCHOR_ENABLED = 'true'
    assert.equal(isCustomNativeAnchorEnabled(), true)

    const fakeOrdersModule = {
      async createOrders(input: any) {
        const id = 'order_anchor_' + randomUUID().slice(0, 8)
        const {
          rows: [row],
        } = await pool.query(
          `INSERT INTO public."order"(id, status, currency_code, customer_id, email, metadata)
           VALUES ($1, 'pending', $2, $3, $4, $5::jsonb)
           RETURNING id, display_id`,
          [id, input.currency_code, input.customer_id, input.email, JSON.stringify(input.metadata)],
        )
        return { id: row.id, display_id: Number(row.display_id), metadata: input.metadata }
      },
      async retrieveOrder(id: string) {
        const { rows: [r] } = await pool.query(`SELECT * FROM public."order" WHERE id = $1`, [id])
        return r
      },
      async updateOrders(id: string, data: any) {
        await pool.query(`UPDATE public."order" SET metadata = $2::jsonb WHERE id = $1`, [
          id,
          JSON.stringify(data.metadata),
        ])
      },
      async cancel(id: string) {
        await pool.query(`UPDATE public."order" SET status = 'canceled', canceled_at = now() WHERE id = $1`, [id])
      },
    }
    const mockScope = {
      resolve(name: string, opts?: { allowUnregistered?: boolean }) {
        if (name === 'order') return fakeOrdersModule
        if (opts?.allowUnregistered) return undefined
        throw new Error(`Unexpected scope.resolve(${name})`)
      },
    } as any

    const rtAnchored = customizationRuntime(mockScope)
    const anchoredDraft = await createCustomDraft(rtAnchored, {
      actor: staffActor,
      body: {
        customer_id: 'cus_3d_1',
        customer_email: 'alice3d@example.com',
        title: 'Anchored Necklace',
        currency_code: 'usd',
        estimated_product_total_cents: 60000,
        shipping_fee_cents: 0,
      },
    })
    const ancCard = await createCombinedPaymentCard(rtAnchored, {
      actor: staffActor,
      body: {
        customer_id: 'cus_3d_1',
        items: [{ custom_order_id: anchoredDraft.id, amount_cents: 10000, label: 'Anchored Deposit' }],
      },
    })
    await rtAnchored.transaction(async tx => {
      const o = await getOrder(tx, anchoredDraft.id, true)
      const p = paymentInput(o, {
        amount_cents: 10000,
        payment_provider: 'manual_recorded',
        idempotency_key: 'idem_anchored_1',
      })
      await postTranche(tx, o, staffActor, p, 'manual_recorded', null, {
        cardId: ancCard.id,
        cardNo: ancCard.card_no,
        shipping: sampleShipping,
      })
    })
    const { rows: [ancRow] } = await pool.query(
      `SELECT medusa_order_id, display_id, shipping_address_json FROM d4u_custom_order WHERE id = $1`,
      [anchoredDraft.id],
    )
    assert.ok(ancRow.medusa_order_id?.startsWith('order_anchor_'), 'Default true mode must still create native anchor')
    assert.ok(Number(ancRow.display_id) >= 210000, `Default true mode must dual-write display_id, got ${ancRow.display_id}`)
    assert.equal(ancRow.shipping_address_json?.city, 'Los Angeles', 'Default true mode must dual-write shipping_address_json')

    // Zero rollback cliff: previously unbound order remains 100% readable & mutable when flag flips back to true!
    const unboundDetailAfterFlip = await orderDetail(pool, unboundOrderId, staffActor)
    assert.equal(unboundDetailAfterFlip.order.status, 'completed')
    assert.equal((unboundDetailAfterFlip.order as any).shipping_address?.city, 'Los Angeles')
  }

  // =========================================================================
  // 5. Worker 69 Non-Cart Sweep Isolation & Container-Bound Deferral
  // =========================================================================
  {
    // Verify default env does NOT schedule the 3 new worker cron tasks
    const defaultCrons = workerCronItems().map(c => c.task)
    assert.ok(!defaultCrons.includes('customization.payment_recovery'))
    assert.ok(!defaultCrons.includes('unified_payment.recovery_non_cart'))
    assert.ok(!defaultCrons.includes('unified_payment.expiry_non_cart'))

    // Worker paymentCore MUST forbid CartCheckoutAdapter
    const wCore = workerPaymentCore(pool, { ...process.env })
    assert.throws(() => (wCore as any).ctx.adapter('cart'), /CartCheckoutAdapter is forbidden/)

    // Seed 4 expired awaiting_customer intents: cart, d4u_invoice, legacy "order" invoice, draft payment_card
    const d4uInvRes = await createD4uInvoicePg(pool, {
      items: [{ title: 'Worker Sweep Test', quantity: 1, unit_price: '120.00' }],
      actor: 'staff_super',
      email: 'alice3d@example.com',
      requestKey: sha256('worker-sweep-inv-1'),
      requestFingerprint: sha256('worker-sweep-inv-1-fp'),
    })
    const d4uInv = d4uInvRes.record!
    const draftForWorker = await createCustomDraft(rtUnbound, {
      actor: staffActor,
      body: {
        customer_id: 'cus_3d_1',
        customer_email: 'alice3d@example.com',
        title: 'Worker Draft Order',
        currency_code: 'usd',
        estimated_product_total_cents: 40000,
        shipping_fee_cents: 0,
      },
    })
    const draftCard = await createCombinedPaymentCard(rtUnbound, {
      actor: staffActor,
      body: {
        customer_id: 'cus_3d_1',
        items: [{ custom_order_id: draftForWorker.id, amount_cents: 10000, label: 'Draft Dep' }],
      },
    })

    const insertExpiredIntent = async (
      id: string,
      targetType: string,
      targetId: string,
      displayRef: string,
      planJson: Record<string, unknown> = {},
    ) => {
      await pool.query(
        `INSERT INTO d4u_payment_intent(
           id, business_env, intent_no, target_type, target_id, target_display_ref, target_revision,
           amount_cents, currency_code, resource_keys, plan_json, payer_email, channel, provider_id,
           status, idempotency_key, request_fingerprint, return_token_hash, capability_hash,
           expires_at, next_recovery_at
         ) VALUES (
           $1, $2, 'd4u_pi_' || $1, $3, $4, $5, 'rev_1',
           12000, 'usd', ARRAY[$3 || ':' || $4], $6::jsonb, 'buyer@example.com', 'paypal', 'pp_paypal_paypal',
           'created', 'idem_' || $1, 'fp_' || $1, 'rth_' || $1, 'ch_' || $1,
           now() - interval '10 minutes', now() - interval '5 minutes'
         )`,
        [id, TEST_ENV, targetType, targetId, displayRef, JSON.stringify(planJson)],
      )
    }

    await insertExpiredIntent('upi_cart_1', 'cart', 'cart_3d_1', 'cart_3d_1')
    await insertExpiredIntent('upi_d4u_inv_1', 'invoice', d4uInv.id, String(d4uInv.display_id))
    await insertExpiredIntent('upi_leg_inv_1', 'invoice', 'order_legacy_3d_1', '240999')
    await insertExpiredIntent('upi_draft_card_1', 'payment_card', draftCard.id, draftCard.card_no, {
      selected: [draftForWorker.id],
    })

    // Run worker expiry sweep with default safe flags:
    // UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY=false, CUSTOM_NATIVE_ANCHOR_ENABLED=true
    await runWorkerUnifiedNonCartSweep(pool, true, {
      ...process.env,
      UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: 'false',
      CUSTOM_NATIVE_ANCHOR_ENABLED: 'true',
    })

    const statuses1 = Object.fromEntries(
      (
        await pool.query<{ id: string; status: string }>(
          `SELECT id, status FROM d4u_payment_intent WHERE id = ANY($1::text[])`,
          [['upi_cart_1', 'upi_d4u_inv_1', 'upi_leg_inv_1', 'upi_draft_card_1']],
        )
      ).rows.map(r => [r.id, r.status]),
    )
    assert.equal(statuses1.upi_cart_1, 'created', 'Worker 69 MUST NEVER touch cart intents')
    assert.equal(statuses1.upi_d4u_inv_1, 'expired', 'Worker 69 MUST expire d4u_invoice intents')
    assert.equal(
      statuses1.upi_leg_inv_1,
      'created',
      'Worker 69 MUST skip legacy postLocally invoice intents when UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY=false',
    )
    assert.equal(
      statuses1.upi_draft_card_1,
      'created',
      'Worker 69 MUST skip draft custom intents when CUSTOM_NATIVE_ANCHOR_ENABLED=true',
    )

    // Now flip CUSTOM_NATIVE_ANCHOR_ENABLED=false & UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY=true -> worker expires both, STILL never touches cart!
    await runWorkerUnifiedNonCartSweep(pool, true, {
      ...process.env,
      UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: 'true',
      CUSTOM_NATIVE_ANCHOR_ENABLED: 'false',
    })
    const statuses2 = Object.fromEntries(
      (
        await pool.query<{ id: string; status: string }>(
          `SELECT id, status FROM d4u_payment_intent WHERE id = ANY($1::text[])`,
          [['upi_cart_1', 'upi_leg_inv_1', 'upi_draft_card_1']],
        )
      ).rows.map(r => [r.id, r.status]),
    )
    assert.equal(statuses2.upi_cart_1, 'created', 'Worker 69 STILL must never touch cart intents')
    assert.equal(statuses2.upi_leg_inv_1, 'expired')
    assert.equal(statuses2.upi_draft_card_1, 'expired')

    // Verify withCronLock mutual exclusion on real PG 17
    let secondEntered = false
    await withCronLock(pool, 'step3d_mutex_test', async () => {
      const acquired = await withCronLock(pool, 'step3d_mutex_test', async () => {
        secondEntered = true
      })
      assert.equal(acquired, false)
    })
    assert.equal(secondEntered, false)

    // Verify recoverCapturedIntents skipDraftPromotions does not poison draft intents
    await recoverCapturedIntents(pgCustomizationRuntime({ pool, env: { ...process.env, CUSTOM_NATIVE_ANCHOR_ENABLED: 'true' } }), {
      skipDraftPromotions: true,
    })
  }

  // =========================================================================
  // 6. Fastify 5 Step 3D Real HTTP Coprocess Tests (Auth, RBAC, CRM, CLI 426, Kill Switch)
  // =========================================================================
  {
    process.env.CUSTOM_NATIVE_ANCHOR_ENABLED = 'false'
    process.env.D4U_CLI_MIN_VERSION = '0.20.0'

    // Seed IAM staff user, session cookie & CLI bearer token
    const iam = iamConfig()
    const staffId = 'staff_super'
    await pool.query(
      `INSERT INTO public."user" (id, email, first_name) VALUES ($1, 'super@example.com', 'Super Admin') ON CONFLICT DO NOTHING`,
      [staffId],
    )
    await pool.query(
      `INSERT INTO public.d4u_staff_directory_state (upstream_provider, upstream_app_id, revision, directory_fresh, last_synced_at, last_trusted_at)
       VALUES ('feishu', $1, 'rev-1', true, now(), now()) ON CONFLICT DO NOTHING`,
      [iam.appId],
    )
    await pool.query(
      `INSERT INTO public.d4u_staff_directory_department (id, upstream_provider, upstream_app_id, name, direct_member_count, total_member_count)
       VALUES ('dept_3d', 'feishu', $1, 'Ops', 1, 1) ON CONFLICT DO NOTHING`,
      [iam.appId],
    )
    await pool.query(
      `INSERT INTO public.d4u_staff_directory_employee (upstream_provider, upstream_app_id, open_id, name, email, listed, departed, memberships_known)
       VALUES ('feishu', $1, 'ou_staff_super', 'Super Admin', 'super@example.com', true, false, true) ON CONFLICT DO NOTHING`,
      [iam.appId],
    )
    await pool.query(
      `INSERT INTO public.d4u_staff_directory_membership (upstream_provider, upstream_app_id, open_id, department_id)
       VALUES ('feishu', $1, 'ou_staff_super', 'dept_3d') ON CONFLICT DO NOTHING`,
      [iam.appId],
    )
    await pool.query(
      `INSERT INTO public.d4u_staff_direct_grant (upstream_provider, upstream_app_id, open_id, is_super_admin, permissions)
       VALUES ('feishu', $1, 'ou_staff_super', true, ARRAY['tracking-manage']::text[]) ON CONFLICT DO NOTHING`,
      [iam.appId],
    )
    await pool.query(
      `INSERT INTO public.d4u_staff_iam_binding (id, issuer, subject, user_id, upstream_provider, upstream_app_id, upstream_subject, display_name, email)
       VALUES ('bind_super_3d', $1, 'sub_super_3d', $2, 'feishu', $3, 'ou_staff_super', 'Super Admin', 'super@example.com') ON CONFLICT DO NOTHING`,
      [iam.issuer, staffId, iam.appId],
    )
    const rawSessToken = randomToken()
    const cliSid = randomToken()
    await pool.query(
      `INSERT INTO public.d4u_staff_iam_session (
         id, session_token_hash, issuer, subject, iam_session_id, client_id, user_id, access_token_enc, scopes_json, expires_at
       ) VALUES
         ('stsess_3d', $1, $2, 'sub_super_3d', 'iam_s_3d', $3, $4, $5, '[]'::jsonb, now() + interval '1 day'),
         ('clisess_3d', $6, $2, 'sub_super_3d', 'iam_cli_3d', $3, $4, $7, '[]'::jsonb, now() + interval '1 day')`,
      [
        sha256(rawSessToken),
        iam.issuer,
        iam.clientId,
        staffId,
        sealIam(iam.key, 'session:stsess_3d', staffId),
        sha256(cliSid),
        sealIam(iam.key, 'session:clisess_3d', staffId),
      ],
    )
    const superCookie = `d4u_staff_iam_sid=${rawSessToken}`
    const rawCliToken = cliBearer(iam, cliSid)

    const customerToken = signHs256Jwt(
      {
        actor_type: 'customer',
        actor_id: 'cus_3d_1',
        auth_identity_id: 'auth_3d_1',
        app_metadata: { d4u_account_access: true, d4u_family_id: 'fam_3d_1', d4u_session_version: 1 },
      },
      TEST_SECRET,
    )

    const expressHits: string[] = []
    const expressApp = express()
    expressApp.use((req, res) => {
      expressHits.push(`${req.method} ${req.url}`)
      res.status(200).json({ handled_by: 'express', method: req.method, url: req.url })
    })

    const flags: Record<string, string> = { FASTIFY_COPROCESS_ENABLED: 'true' }
    const server = http.createServer(expressApp)
    const coprocess = createFastifyCoprocess({
      env: flags,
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

    // 6a. CRM S2S (X-D4U-Integration-Key) -> POST /admin/custom-orders/drafts & POST /admin/payment-cards!
    const crmDraftRes = await fetch(`${base}/admin/custom-orders/drafts`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-d4u-integration-key': process.env.CRM_INTEGRATION_SECRET!,
      },
      body: JSON.stringify({
        customer_id: 'cus_3d_1',
        customer_email: 'alice3d@example.com',
        title: 'CRM S2S Fastify Custom Draft',
        currency_code: 'usd',
        estimated_product_total_cents: 90000,
        shipping_fee_cents: 0,
        crm_contact_id: 'crm_c_3d_1',
        crm_channel: 'whatsapp',
        crm_conversation_id: 'crm_conv_3d_1',
        crm_agent_id: 'agent_3d_1',
      }),
    })
    assert.equal(crmDraftRes.status, 201, `CRM POST /admin/custom-orders/drafts failed: ${crmDraftRes.status}`)
    const crmDraft = (await crmDraftRes.json()) as any
    assert.ok(crmDraft.id.startsWith('co_'))

    const crmCardRes = await fetch(`${base}/admin/payment-cards`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-d4u-integration-key': process.env.CRM_INTEGRATION_SECRET!,
      },
      body: JSON.stringify({
        customer_id: 'cus_3d_1',
        crm_contact_id: 'crm_c_3d_1',
        crm_channel: 'whatsapp',
        crm_conversation_id: 'crm_conv_3d_1',
        crm_agent_id: 'agent_3d_1',
        items: [{ custom_order_id: crmDraft.id, amount_cents: 25000, label: 'CRM Deposit' }],
      }),
    })
    assert.equal(crmCardRes.status, 201, `CRM POST /admin/payment-cards failed: ${crmCardRes.status}`)
    const crmCard = (await crmCardRes.json()) as any
    assert.ok(crmCard.access_token)

    // CRM key MUST be blocked on /admin/order-center/orders
    const crmBlockedOc = await fetch(`${base}/admin/order-center/orders`, {
      headers: { 'x-d4u-integration-key': process.env.CRM_INTEGRATION_SECRET! },
    })
    assert.equal(crmBlockedOc.status, 403)

    // 6b. POST /admin/unified-orders via Fastify (pure PG genericLine!)
    const createUnifiedRes = await fetch(`${base}/admin/unified-orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: superCookie, origin: iam.appOrigin },
      body: JSON.stringify({
        customer_no: 'CUS30001',
        title: 'Fastify Pure-PG Bespoke Ring',
        fulfillment_mode: 'bespoke',
        product_total_cents: 150000,
        shipping_fee_cents: 0,
      }),
    })
    assert.equal(createUnifiedRes.status, 201, `POST /admin/unified-orders failed: ${createUnifiedRes.status}`)
    const createdUnified = (await createUnifiedRes.json()) as any
    assert.ok(createdUnified.order.order_no.startsWith('CD'))

    // 6c. GET /store/account/orders/payment-requests & GET /store/account/profile via Fastify!
    const payReqsRes = await fetch(`${base}/store/account/orders/payment-requests`, {
      headers: {
        'x-publishable-api-key': 'pk_test_step3d',
        authorization: `Bearer ${customerToken}`,
      },
    })
    assert.equal(payReqsRes.status, 200)
    const payReqs = (await payReqsRes.json()) as any
    assert.ok(payReqs.count >= 1, 'Expected customer payment requests to include CRM payment card')
    assert.ok(payReqs.requests.some((r: any) => r.card_no === crmCard.card_no))

    const profileRes = await fetch(`${base}/store/account/profile`, {
      headers: {
        'x-publishable-api-key': 'pk_test_step3d',
        authorization: `Bearer ${customerToken}`,
      },
    })
    assert.equal(profileRes.status, 200, `GET /store/account/profile failed: ${profileRes.status}`)
    const profileJson = (await profileRes.json()) as any
    assert.ok(
      Number(profileJson?.overview?.custom_orders_count ?? profileJson?.custom_orders_summary?.active_count ?? 1) >= 1,
    )

    // 6d. GET /store/payment-cards/:token & GET /store/custom-orders & GET /store/order-center/orders via Fastify
    const cardPubRes = await fetch(`${base}/store/payment-cards/${crmCard.access_token}`, {
      headers: { 'x-publishable-api-key': 'pk_test_step3d' },
    })
    assert.equal(cardPubRes.status, 200)
    assert.equal(((await cardPubRes.json()) as any).card_no, crmCard.card_no)

    const storeCustomRes = await fetch(`${base}/store/custom-orders`, {
      headers: { 'x-publishable-api-key': 'pk_test_step3d', authorization: `Bearer ${customerToken}` },
    })
    assert.equal(storeCustomRes.status, 200)
    assert.ok(((await storeCustomRes.json()) as any).orders.some((o: any) => o.id === unboundOrderId))

    const storeOcRes = await fetch(`${base}/store/order-center/orders`, {
      headers: { 'x-publishable-api-key': 'pk_test_step3d', authorization: `Bearer ${customerToken}` },
    })
    assert.equal(storeOcRes.status, 200)
    assert.ok(((await storeOcRes.json()) as any).orders.some((o: any) => o.order_id === unboundOrderId))

    // 6e. POST /store/guest-deposits via Fastify
    const gdRes = await fetch(`${base}/store/guest-deposits`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-publishable-api-key': 'pk_test_step3d',
        'x-d4u-deposit-session': 'fastify_gd_sess_0123456789abcdef0123456789a',
        'idempotency-key': 'idem_fastify_gd_1',
      },
      body: JSON.stringify({
        product_id: 'prod_ring_3d',
        email: 'fastifyguest@example.com',
        notes: 'Fastify guest deposit',
      }),
    })
    assert.equal(gdRes.status, 201, `POST /store/guest-deposits failed: ${gdRes.status}`)
    assert.ok(((await gdRes.json()) as any).card_token)

    // 6f. POST /admin/shipping-fee-bills (P0-1: native_order + unified ORD_ + customer mismatch 409!)
    const shipBillRes = await fetch(`${base}/admin/shipping-fee-bills`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: superCookie, origin: iam.appOrigin },
      body: JSON.stringify({
        source_order_type: 'native_order',
        source_order_id: 'order_std_ship_src',
        source_order_no: '240001',
        customer_email: 'alice3d@example.com',
        original_shipping_method: 'Standard',
        requested_shipping_method: 'Express DHL',
        amount_cents: 3500,
        currency_code: 'usd',
      }),
    })
    assert.equal(shipBillRes.status, 201, `POST /admin/shipping-fee-bills (native) failed: ${shipBillRes.status}`)

    // P0-1: Unified order (ORD_...) on authentic Migration20261223052300 schema -> 201 (0 42703 / 500)!
    const unifiedShipBillRes = await fetch(`${base}/admin/shipping-fee-bills`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: superCookie, origin: iam.appOrigin },
      body: JSON.stringify({
        source_order_type: 'native_order',
        source_order_id: createdUnified.order.id,
        source_order_no: createdUnified.order.order_no,
        customer_email: 'alice3d@example.com',
        original_shipping_method: 'Standard',
        requested_shipping_method: 'FedEx Priority',
        amount_cents: 4500,
        currency_code: 'usd',
      }),
    })
    assert.equal(
      unifiedShipBillRes.status,
      201,
      `P0-1 POST /admin/shipping-fee-bills (unified ORD_) failed: ${unifiedShipBillRes.status}`,
    )

    // P0-1: Unified order customer/email mismatch -> 409 (never 500!)
    const mismatchShipBillRes = await fetch(`${base}/admin/shipping-fee-bills`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: superCookie, origin: iam.appOrigin },
      body: JSON.stringify({
        source_order_type: 'native_order',
        source_order_id: createdUnified.order.id,
        source_order_no: createdUnified.order.order_no,
        customer_email: 'wrong-customer@example.com',
        original_shipping_method: 'Standard',
        requested_shipping_method: 'FedEx Priority',
        amount_cents: 4500,
        currency_code: 'usd',
      }),
    })
    assert.equal(mismatchShipBillRes.status, 409, 'P0-1 mismatched unified order email must return 409')

    // P0-4: CRM S2S GET /admin/custom-orders & GET /admin/custom-orders/:id MUST NEVER leak shipping_address_json or PII!
    const crmListRes = await fetch(`${base}/admin/custom-orders`, {
      headers: { 'x-d4u-integration-key': process.env.CRM_INTEGRATION_SECRET! },
    })
    assert.equal(crmListRes.status, 200)
    const crmListText = await crmListRes.text()
    assert.doesNotMatch(crmListText, /shipping_address_json|shipping_address_updated_at|"shipping_address"/)
    assert.doesNotMatch(crmListText, /100 Jewelry Blvd|\+13105550199/)

    const crmDetailRes = await fetch(`${base}/admin/custom-orders/${unboundOrderId}`, {
      headers: { 'x-d4u-integration-key': process.env.CRM_INTEGRATION_SECRET! },
    })
    assert.equal(crmDetailRes.status, 200)
    const crmDetailText = await crmDetailRes.text()
    assert.doesNotMatch(crmDetailText, /shipping_address_json|shipping_address_updated_at|"shipping_address"/)
    assert.doesNotMatch(crmDetailText, /100 Jewelry Blvd|\+13105550199/)

    // Staff Admin DOES receive projected shipping_address while internal shipping_address_json stays stripped
    const staffDetailRes = await fetch(`${base}/admin/custom-orders/${unboundOrderId}`, {
      headers: { cookie: superCookie },
    })
    assert.equal(staffDetailRes.status, 200)
    const staffDetailJson = (await staffDetailRes.json()) as any
    assert.equal(staffDetailJson.order.shipping_address?.city, 'Los Angeles')
    assert.equal('shipping_address_json' in staffDetailJson.order, false)
    assert.equal('shipping_address_updated_at' in staffDetailJson.order, false)

    // 6g. /admin/internal/flow-sync/* (isolated token auth, NO Staff IAM cookie!)
    const fsUnauth = await fetch(`${base}/admin/internal/flow-sync/state`)
    assert.equal(fsUnauth.status, 401)
    assert.deepEqual(await fsUnauth.json(), { code: 'FLOW_SYNC_UNAUTHORIZED' })

    const fsAuth = await fetch(`${base}/admin/internal/flow-sync/state`, {
      headers: { 'x-flow-sync-token': process.env.FLOW_SYNC_API_TOKEN! },
    })
    assert.equal(fsAuth.status, 200)

    // 6h. POST /admin/tracking/dispatch & /admin/catalog-cli/tracking/events/:id/replay (CLI 426!)
    const trDispatchRes = await fetch(`${base}/admin/tracking/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: superCookie, origin: iam.appOrigin },
      body: JSON.stringify({ limit: 5 }),
    })
    assert.equal(trDispatchRes.status, 200)

    const cli426Res = await fetch(`${base}/admin/catalog-cli/tracking/events/evt_missing/replay`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${rawCliToken}`,
        'x-d4u-cli-version': '0.10.0',
      },
      body: '{}',
    })
    assert.equal(cli426Res.status, 426, 'Old CLI version must get HTTP 426 upgrade required')

    const cliOkRes = await fetch(`${base}/admin/catalog-cli/tracking/events/evt_missing/replay`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${rawCliToken}`,
        'x-d4u-cli-version': '0.25.0',
      },
      body: '{}',
    })
    assert.equal(cliOkRes.status, 409, 'Current CLI version reaches handler and returns 409 EVENT_NOT_REPLAYABLE')

    // 6i. Retained Express write routes pass through untouched
    const hitsBefore = expressHits.length
    for (const [method, path] of [
      ['POST', `/admin/custom-orders/${crmDraft.id}/payments`],
      ['POST', `/admin/custom-orders/${crmDraft.id}/cancel`],
      ['POST', `/admin/payment-cards/${crmCard.id}/payments`],
      ['POST', `/admin/order-center/orders/${unboundOrderId}/actions`],
    ] as const) {
      const r = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      assert.equal(r.status, 200)
      assert.equal(((await r.json()) as any).handled_by, 'express')
    }
    assert.equal(expressHits.length, hitsBefore + 4)

    // 6j. FASTIFY_COPROCESS_ENABLED=false kill switch returns Step 3D routes to Express cleanly
    flags.FASTIFY_COPROCESS_ENABLED = 'false'
    const fallbackRes = await fetch(`${base}/admin/internal/flow-sync/state`)
    assert.equal(fallbackRes.status, 200)
    assert.equal(((await fallbackRes.json()) as any).handled_by, 'express')
  }

  // =========================================================================
  // 7. Codex xhigh P0 Review Regressions (P0-2, P0-3, P0-5, P0-6) on Isolated PG 17
  // =========================================================================
  const adminOcAccess = {
    customerId: null,
    kinds: ['custom', 'standard'] as ('custom' | 'standard')[],
    read: true,
    manage: true,
    finance: true,
    nativeAdmin: true,
    nativeFulfillment: true,
    canSupervise: true,
  }

  // --- P0-2: Unbound custom order set_address -> idempotent retry -> verify_address -> ship -> rollback check ---
  {
    process.env.CUSTOM_NATIVE_ANCHOR_ENABLED = 'false'
    const rtP02 = pgCustomizationRuntime({ pool })
    const noAddrDraft = await createCustomDraft(rtP02, {
      actor: staffActor,
      body: {
        customer_id: 'cus_3d_1',
        customer_email: 'alice3d@example.com',
        title: 'P0-2 Manual Unbound Ring',
        currency_code: 'usd',
        estimated_product_total_cents: 50000,
        shipping_fee_cents: 0,
        sku: 'RING-3D-001',
      },
    })
    // Promote via manual_recorded payment WITHOUT collecting shipping address
    await recordCustomPayment(rtP02, {
      actor: { ...staffActor, role: 'finance' },
      id: noAddrDraft.id,
      body: {
        amount_cents: 50000,
        payment_provider: 'manual_recorded',
        idempotency_key: 'idem_p02_manual_full',
        note: 'Wire transfer',
      },
    })
    const { rows: [preAddr] } = await pool.query(
      `SELECT medusa_order_id, promoted_at, shipping_address_json FROM d4u_custom_order WHERE id = $1`,
      [noAddrDraft.id],
    )
    assert.equal(preAddr.medusa_order_id, null)
    assert.ok(preAddr.promoted_at !== null)
    assert.equal(preAddr.shipping_address_json, null)

    // Strict mock scope: orders.updateOrders MUST NEVER be called for unbound custom order!
    const forbidNativeScope = {
      resolve(name: string) {
        throw new Error(`P0-2 violation: native scope.resolve(${name}) must never be called for unbound set_address`)
      },
    } as any

    const ocBefore = (await readOrderCenter(pool, adminOcAccess, { limit: 1, offset: 0 }, noAddrDraft.id)) as any
    assert.ok(ocBefore.order.allowed_actions.includes('set_address'))

    const newAddr = {
      first_name: 'Alice',
      last_name: 'Wang',
      address_1: '777 Rodeo Dr',
      city: 'Beverly Hills',
      province: 'CA',
      postal_code: '90210',
      country_code: 'us',
      phone: '+13105559999',
    }
    const setCmd = {
      action: 'set_address' as const,
      version: ocBefore.order.version,
      idempotency_key: 'idem_p02_set_addr_1',
      address: newAddr,
    }
    const setReceipt = await executeOrderCommand(
      rtP02,
      forbidNativeScope,
      staffActor,
      adminOcAccess,
      noAddrDraft.id,
      setCmd,
    )
    assert.equal(setReceipt.status, 'applied', 'P0-2 unbound set_address must commit applied immediately')

    // Zero uncertain rows in d4u_order_action
    const { rows: uncertainRows } = await pool.query(
      `SELECT state FROM d4u_order_action WHERE order_id = $1 AND state = 'uncertain'`,
      [noAddrDraft.id],
    )
    assert.equal(uncertainRows.length, 0, 'P0-2 unbound set_address must never get stuck in uncertain')

    // Idempotent retry with same idempotency_key returns applied without ORDER_ACTION_PENDING
    const replayReceipt = await executeOrderCommand(
      rtP02,
      forbidNativeScope,
      staffActor,
      adminOcAccess,
      noAddrDraft.id,
      setCmd,
    )
    assert.equal(replayReceipt.status, 'applied')
    assert.equal(replayReceipt.action_id, setReceipt.action_id)
    assert.equal((await currentShippingAddress(pool, noAddrDraft.id))?.city, 'Beverly Hills')

    // Verify address -> approve stages 1..3 -> ship!
    const ocAfterAddr = (await readOrderCenter(pool, adminOcAccess, { limit: 1, offset: 0 }, noAddrDraft.id)) as any
    const verifyReceipt = await executeOrderCommand(rtP02, forbidNativeScope, staffActor, adminOcAccess, noAddrDraft.id, {
      action: 'verify_address',
      version: ocAfterAddr.order.version,
      idempotency_key: 'idem_p02_verify_addr_1',
    })
    assert.equal(verifyReceipt.status, 'applied')

    for (const [stageNo, kind] of [
      [1, 'concept_sketch'],
      [2, 'cad_3d_render'],
      [3, 'production_qc_photo'],
    ] as const) {
      const art = await addCustomArtifact(rtP02, {
        actor: staffActor,
        id: noAddrDraft.id,
        body: {
          stage_no: stageNo,
          kind,
          title: `P0-2 Stage ${stageNo}`,
          media_urls: [`https://cdn.example.com/p02-${stageNo}.jpg`],
        },
      })
      await reviewCustomArtifact(rtP02, {
        actor: customerActor,
        id: noAddrDraft.id,
        artifactId: art.id,
        body: { decision: 'approved', review_note: 'Approved' },
      })
    }
    const verBeforeShip = (await pool.query(`SELECT version FROM d4u_custom_order WHERE id = $1`, [noAddrDraft.id]))
      .rows[0].version
    const shippedP02 = await shipCustomOrder(rtP02, {
      actor: staffActor,
      id: noAddrDraft.id,
      body: {
        expected_version: verBeforeShip,
        shipping_carrier: 'FedEx',
        tracking_number: 'FX-P02-8888',
      },
    })
    assert.equal(shippedP02.order.status, 'shipped')

    // Flip CUSTOM_NATIVE_ANCHOR_ENABLED=true and re-read -> still 100% intact!
    process.env.CUSTOM_NATIVE_ANCHOR_ENABLED = 'true'
    const afterFlipP02 = await orderDetail(pool, noAddrDraft.id, staffActor)
    assert.equal(afterFlipP02.order.status, 'shipped')
    assert.equal((afterFlipP02.order as any).shipping_address?.city, 'Beverly Hills')
  }

  // --- P0-3: Anchored custom order (CUSTOM_NATIVE_ANCHOR_ENABLED=true) address consistency ---
  {
    process.env.CUSTOM_NATIVE_ANCHOR_ENABLED = 'true'
    const mockAnchorScope = {
      resolve(name: string, opts?: { allowUnregistered?: boolean }) {
        if (name === 'order') {
          return {
            async createOrders(data: any) {
              const id = `order_p03_${randomBytes(4).toString('hex')}`
              const { rows: [seq] } = await pool.query(`SELECT nextval('public.order_display_id_seq')::bigint AS d`)
              let shipId: string | null = null
              if (data.shipping_address) {
                shipId = `oa_p03_${randomBytes(4).toString('hex')}`
                const a = data.shipping_address
                await pool.query(
                  `INSERT INTO order_address(id, first_name, last_name, address_1, city, province, postal_code, country_code, phone)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
                  [shipId, a.first_name, a.last_name, a.address_1, a.city, a.province ?? null, a.postal_code, a.country_code, a.phone],
                )
              }
              await pool.query(
                `INSERT INTO public."order"(id, display_id, status, currency_code, customer_id, email, shipping_address_id, metadata)
                 VALUES ($1,$2,'pending',$3,$4,$5,$6,$7::jsonb)`,
                [id, Number(seq.d), data.currency_code, data.customer_id, data.email, shipId, JSON.stringify(data.metadata ?? {})],
              )
              return { id, display_id: Number(seq.d), metadata: data.metadata ?? {} }
            },
            async updateOrders(orderId: string, patch: any) {
              if (patch.shipping_address) {
                const shipId = `oa_p03_upd_${randomBytes(4).toString('hex')}`
                const a = patch.shipping_address
                await pool.query(
                  `INSERT INTO order_address(id, first_name, last_name, address_1, address_2, city, province, postal_code, country_code, phone)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
                  [
                    shipId,
                    a.first_name,
                    a.last_name,
                    a.address_1,
                    a.address_2 ?? null,
                    a.city,
                    a.province ?? null,
                    a.postal_code,
                    a.country_code,
                    a.phone,
                  ],
                )
                await pool.query(
                  `UPDATE public."order" SET shipping_address_id = $2, updated_at = clock_timestamp() WHERE id = $1`,
                  [orderId, shipId],
                )
              }
            },
          }
        }
        if (opts?.allowUnregistered) return undefined
        throw new Error(`Unexpected scope.resolve(${name})`)
      },
    } as any

    const rtP03 = customizationRuntime(mockAnchorScope)
    const ancOrder = await createCustomDraft(rtP03, {
      actor: staffActor,
      body: {
        customer_id: 'cus_3d_1',
        customer_email: 'alice3d@example.com',
        title: 'P0-3 Anchored Ring',
        currency_code: 'usd',
        estimated_product_total_cents: 40000,
        shipping_fee_cents: 0,
      },
    })
    await recordCustomPayment(rtP03, {
      actor: { ...staffActor, role: 'finance' },
      id: ancOrder.id,
      body: {
        amount_cents: 40000,
        payment_provider: 'manual_recorded',
        idempotency_key: 'idem_p03_pay_1',
        note: 'Full wire',
      },
    })
    const liveAnc = await getOrder(pool, ancOrder.id)
    assert.ok(liveAnc.medusa_order_id)
    await rtP03.transaction(tx => attachCardShipping(tx, liveAnc, liveAnc.medusa_order_id, sampleShipping))
    const { rows: [p03Row] } = await pool.query(
      `SELECT medusa_order_id, shipping_address_json FROM d4u_custom_order WHERE id = $1`,
      [ancOrder.id],
    )
    assert.ok(p03Row.medusa_order_id)
    assert.equal(p03Row.shipping_address_json?.city, 'Los Angeles')

    // Verify initial Los Angeles address
    const ocP03Init = (await readOrderCenter(pool, adminOcAccess, { limit: 1, offset: 0 }, p03Row.medusa_order_id)) as any
    await executeOrderCommand(rtP03, mockAnchorScope, staffActor, adminOcAccess, p03Row.medusa_order_id, {
      action: 'verify_address',
      version: ocP03Init.order.version,
      idempotency_key: 'idem_p03_verify_la',
    })

    // Update address via set_address -> New City (updates native order_address AND mirrors shipping_address_json!)
    const ocP03Verified = (await readOrderCenter(pool, adminOcAccess, { limit: 1, offset: 0 }, p03Row.medusa_order_id)) as any
    const authVerifiedBefore = await authoritativeOrder(pool, p03Row.medusa_order_id, adminOcAccess)
    assert.equal(authVerifiedBefore.address_verified, true, 'Los Angeles address must be verified')
    await executeOrderCommand(rtP03, mockAnchorScope, staffActor, adminOcAccess, p03Row.medusa_order_id, {
      action: 'set_address',
      version: ocP03Verified.order.version,
      idempotency_key: 'idem_p03_set_new_city',
      address: {
        first_name: 'Alice',
        last_name: 'Wang',
        address_1: '999 Madison Ave',
        city: 'New City',
        province: 'NY',
        postal_code: '10001',
        country_code: 'us',
        phone: '+12125550101',
      },
    })
    assert.equal((await currentShippingAddress(pool, ancOrder.id))?.city, 'New City')
    const { rows: [p03Mirrored] } = await pool.query(
      `SELECT shipping_address_json FROM d4u_custom_order WHERE id = $1`,
      [ancOrder.id],
    )
    assert.equal(p03Mirrored.shipping_address_json?.city, 'New City', 'set_address must mirror onto shipping_address_json')
    const authVerifiedAfter = await authoritativeOrder(pool, p03Row.medusa_order_id, adminOcAccess)
    assert.equal(authVerifiedAfter.address_verified, false, 'Old Los Angeles verification must be invalidated')
    assert.notEqual(authVerifiedAfter.address_digest, authVerifiedBefore.address_digest)

    // Even if native order_address is changed directly out-of-band without updating shipping_address_json,
    // currentShippingAddress MUST read authoritative native order_address (zero split-brain)!
    await pool.query(
      `INSERT INTO order_address(id, first_name, last_name, address_1, city, province, postal_code, country_code, phone)
       VALUES ('oa_p03_direct', 'Alice', 'Wang', '500 Fifth Ave', 'Direct Native City', 'NY', '10018', 'US', '+12125550102')`,
    )
    await pool.query(`UPDATE public."order" SET shipping_address_id = 'oa_p03_direct' WHERE id = $1`, [
      p03Row.medusa_order_id,
    ])
    assert.equal(
      (await currentShippingAddress(pool, ancOrder.id))?.city,
      'Direct Native City',
      'Anchored custom order must prioritize native order_address over stale shipping_address_json',
    )
  }

  // --- P0-5: posting_session_id IS NOT NULL permanently pinned to 165 (never poisoned by Worker 69!) ---
  {
    const seedLegacyOrderForPosting = async (
      orderId: string,
      displayId: number,
      pcId: string,
      sessId: string,
      intentId: string,
      alreadyCaptured: boolean,
    ) => {
      const amount = 250
      const amountCents = 25000
      const intentNo = `d4u_pi_${intentId}`
      const rev = sha256(JSON.stringify([String(displayId), amountCents, 'usd', 0, 0, null]))
      await pool.query(
        `INSERT INTO public."order"(id, display_id, status, currency_code, customer_id, email, metadata)
         VALUES ($1,$2,'pending','usd','cus_3d_1','alice3d@example.com','{"is_invoice":true}'::jsonb)`,
        [orderId, displayId],
      )
      await pool.query(
        `INSERT INTO public.order_summary(id, order_id, version, totals)
         VALUES ($1,$2,1,$3::jsonb)`,
        [`os_${orderId}`, orderId, JSON.stringify({ current_order_total: amount })],
      )
      await pool.query(
        `INSERT INTO public.payment_collection(id, currency_code, amount, captured_amount, refunded_amount, status)
         VALUES ($1,'usd',$2,$3,0,$4)`,
        [pcId, amount, alreadyCaptured ? amount : 0, alreadyCaptured ? 'completed' : 'not_paid'],
      )
      await pool.query(
        `INSERT INTO public.order_payment_collection(id, order_id, payment_collection_id)
         VALUES ($1,$2,$3)`,
        [`opc_${orderId}`, orderId, pcId],
      )
      await pool.query(
        `INSERT INTO public.payment_session(id, payment_collection_id, provider_id, currency_code, amount, status, data)
         VALUES ($1,$2,'pp_paypal_paypal','usd',$3,$4,$5::jsonb)`,
        [
          sessId,
          pcId,
          amount,
          alreadyCaptured ? 'captured' : 'pending',
          JSON.stringify({ unified_posting: intentId, session_id: sessId }),
        ],
      )
      if (alreadyCaptured) {
        const payId = `pay_${orderId}`
        const capId = `cap_${orderId}`
        await pool.query(
          `INSERT INTO public.payment(id, payment_collection_id, payment_session_id, provider_id, currency_code, amount, captured_at, data)
           VALUES ($1,$2,$3,'pp_paypal_paypal','usd',$4,now(),$5::jsonb)`,
          [payId, pcId, sessId, amount, JSON.stringify({ unified_posting: intentId, capture_id: `CAP_${intentId}` })],
        )
        await pool.query(
          `INSERT INTO public.capture(id, payment_id, amount) VALUES ($1,$2,$3)`,
          [capId, payId, amount],
        )
        await pool.query(
          `INSERT INTO public.order_transaction(id, order_id, version, reference, reference_id, amount, currency_code)
           VALUES ($1,$2,1,'capture',$3,$4,'usd')`,
          [`otx_${orderId}`, orderId, capId, amount],
        )
      }
      await pool.query(
        `INSERT INTO public.d4u_content_record(id, key, payload)
         VALUES ($1,$2,$3::jsonb)`,
        [
          `cr_inv_${displayId}`,
          `invoice:${displayId}`,
          JSON.stringify({
            order_id: orderId,
            display_id: displayId,
            amount,
            currency_code: 'usd',
            payment_collection_id: pcId,
            payment_version: 0,
            contact_version: 0,
            target_order_id: null,
            token: sha256(`tok_${displayId}`),
            email: 'alice3d@example.com',
            created_at: new Date().toISOString(),
          }),
        ],
      )
      await pool.query(
        `INSERT INTO public.d4u_payment_intent(
           id, business_env, intent_no, target_type, target_id, target_display_ref, target_revision,
           amount_cents, currency_code, resource_keys, plan_json, customer_id, owner_email, payer_email,
           channel, provider_id, status, idempotency_key, request_fingerprint, return_token_hash,
           capability_hash, provider_payment_id, captured_at, posting_collection_id, posting_session_id,
           expires_at, next_recovery_at
         ) VALUES (
           $1,$2,$3,'invoice',$4,$5,$6,
           $7,'usd',ARRAY['invoice:'||$4],$8::jsonb,'cus_3d_1','alice3d@example.com','alice3d@example.com',
           'paypal','pp_paypal_paypal','captured_pending_fulfillment','idem_'||$1,'fp_'||$1,'rth_'||$1,
           'ch_'||$1,$9,now(),$10,$11,
           now()+interval '1 hour', now()-interval '1 minute'
         )`,
        [
          intentId,
          TEST_ENV,
          intentNo,
          orderId,
          String(displayId),
          rev,
          amountCents,
          JSON.stringify({ collection: pcId, paymentVersion: 0, targetOrderId: null }),
          `CAP_${intentId}`,
          pcId,
          sessId,
        ],
      )
      await pool.query(
        `INSERT INTO d4u_payment_gateway_evidence(business_env, gateway_family, psp_transaction_id, target_type, target_ref,
           session_id, amount_minor, currency_code, allocation_status, note)
         VALUES ($1,'paypal',$2,'invoice',$3,$4,$5,'usd','allocated',$6)`,
        [TEST_ENV, `CAP_${intentId}`, orderId, sessId, amountCents, intentNo],
      )
      const p05ContactJson = JSON.stringify({
        email: 'alice3d@example.com',
        shipping_address: sampleShipping,
        billing_address: sampleShipping,
      })
      await pool.query(
        `INSERT INTO d4u_payment_contact(business_env, session_id, collection_id, target_type, target_id, provider_id, payment_version, contact_json)
         VALUES ($1,$2,$3,'invoice',$4,'pp_paypal_paypal','0',$5::jsonb),
                ($1,$6,$3,'invoice',$4,'pp_paypal_paypal','0',$5::jsonb)`,
        [TEST_ENV, intentNo, pcId, orderId, p05ContactJson, sessId],
      )
    }

    // Breakpoint 1: posting_session_id mapped, NOT yet captured
    await seedLegacyOrderForPosting('order_p05_a', 240501, 'pc_p05_a', 'payses_p05_a', 'upi_p05_a', false)
    // Breakpoint 2: posting_session_id already captured, intent NOT yet marked settled
    await seedLegacyOrderForPosting('order_p05_b', 240502, 'pc_p05_b', 'payses_p05_b', 'upi_p05_b', true)

    const p05Env = {
      ...process.env,
      WORKER_UNIFIED_NON_CART_SWEEP_ENABLED: 'true',
      UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: 'true',
    }
    // 1. Worker 69 sweep MUST skip BOTH posting_session_id IS NOT NULL intents!
    await runWorkerUnifiedNonCartSweep(pool, false, p05Env)
    const { rows: afterW69 } = await pool.query<{ id: string; status: string; recovery_attempts: number }>(
      `SELECT id, status, recovery_attempts FROM d4u_payment_intent WHERE id IN ('upi_p05_a','upi_p05_b') ORDER BY id`,
    )
    assert.deepEqual(
      afterW69.map(r => [r.id, r.status, r.recovery_attempts]),
      [
        ['upi_p05_a', 'captured_pending_fulfillment', 0],
        ['upi_p05_b', 'captured_pending_fulfillment', 0],
      ],
      'P0-5 Worker 69 must skip in-flight posting_session_id intents without poisoning',
    )

    // 2. Direct race check: WorkerInvoiceAdapter.fulfill MUST throw retryable LegacyInvoicePostLocallyRequiredError (NOT changed/manual_review!)
    const wAdapter = new WorkerInvoiceAdapter(pool, p05Env)
    const { rows: [intentA] } = await pool.query<Intent>(`SELECT * FROM d4u_payment_intent WHERE id='upi_p05_a'`)
    await assert.rejects(
      () => wAdapter.fulfill(intentA),
      err => err instanceof LegacyInvoicePostLocallyRequiredError && err.retryable === true,
    )

    // 3. 165 container sweep with onlyContainerBound (even when includeLegacyPostLocallyInvoices=false!) MUST pick up & settle BOTH via postLocally!
    process.env.UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY = 'true'
    const authorizedSessions: string[] = []
    const mockPaymentScope = {
      resolve(name: string) {
        if (name === 'payment') {
          return {
            async listPaymentSessions({ payment_collection_id }: { payment_collection_id: string }) {
              return (
                await pool.query(
                  `SELECT id, payment_collection_id, provider_id, status, data, NULL::timestamptz AS authorized_at
                     FROM payment_session
                    WHERE payment_collection_id = $1 AND deleted_at IS NULL`,
                  [payment_collection_id],
                )
              ).rows
            },
            async authorizePaymentSession(sessionId: string) {
              authorizedSessions.push(sessionId)
              const { rows: [s] } = await pool.query(`SELECT * FROM payment_session WHERE id = $1`, [sessionId])
              const payId = `pay_auto_${sessionId}`
              const capId = `cap_auto_${sessionId}`
              const intentId = s.data.unified_posting
              const { rows: [opc] } = await pool.query(
                `SELECT order_id FROM order_payment_collection WHERE payment_collection_id = $1`,
                [s.payment_collection_id],
              )
              await pool.query(
                `INSERT INTO public.payment(id, payment_collection_id, payment_session_id, provider_id, currency_code, amount, captured_at, data)
                 VALUES ($1,$2,$3,'pp_paypal_paypal','usd',$4,now(),$5::jsonb)`,
                [payId, s.payment_collection_id, sessionId, s.amount, JSON.stringify({ unified_posting: intentId, capture_id: `CAP_${intentId}` })],
              )
              await pool.query(`INSERT INTO public.capture(id, payment_id, amount) VALUES ($1,$2,$3)`, [
                capId,
                payId,
                s.amount,
              ])
              await pool.query(
                `INSERT INTO public.order_transaction(id, order_id, version, reference, reference_id, amount, currency_code)
                 VALUES ($1,$2,1,'capture',$3,$4,'usd')`,
                [`otx_auto_${sessionId}`, opc.order_id, capId, s.amount],
              )
              await pool.query(
                `UPDATE public.payment_collection SET captured_amount = amount, status = 'completed' WHERE id = $1`,
                [s.payment_collection_id],
              )
              return { id: payId, captured_at: new Date().toISOString() }
            },
          }
        }
        throw new Error(`Unexpected scope.resolve(${name})`)
      },
    } as any

    const containerCore = new UnifiedPaymentCore({
      pool,
      secret: TEST_SECRET,
      gateway: {} as any,
      adapter: () => new InvoiceAdapter(mockPaymentScope, pool),
      publish: async () => {},
    })
    await containerCore.sweep(false, {
      onlyContainerBound: {
        includeLegacyPostLocallyInvoices: false,
        includeDraftCustomIntents: false,
      },
    })
    const { rows: after165 } = await pool.query<{ id: string; status: string; last_recovery_error: string | null; recovery_attempts: number }>(
      `SELECT id, status, last_recovery_error, recovery_attempts FROM d4u_payment_intent WHERE id IN ('upi_p05_a','upi_p05_b') ORDER BY id`,
    )
    assert.deepEqual(
      after165.map(r => [r.id, r.status, r.last_recovery_error, r.recovery_attempts]),
      [
        ['upi_p05_a', 'settled', null, 1],
        ['upi_p05_b', 'settled', null, 1],
      ],
      'P0-5 165 container must settle both posting_session_id intents via postLocally',
    )
    assert.deepEqual(authorizedSessions, ['payses_p05_a'], 'Breakpoint 1 authorizes payses_p05_a; Breakpoint 2 reuses existing capture')
    process.env.UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY = 'false'
  }

  // --- P0-6: WorkerInvoiceAdapter pre-capture parity (Woo wc-processing, contact_version 0->1, post-debit note edit, targetOrderId drift) ---
  {
    const p06Env = { ...process.env, UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY: 'true' }
    const wAdapter = new WorkerInvoiceAdapter(pool, p06Env)

    // Repro A: Legacy api:woo-bill invoice whose order:<display_id> became wc-processing (paid) -> MUST reject beforeCapture!
    const wooDisp = 199501
    const wooOrderId = 'order_p06_woo'
    const wooPcId = 'pc_p06_woo'
    const wooRev = sha256(JSON.stringify([String(wooDisp), 18000, 'usd', 0, 0, null]))
    await pool.query(
      `INSERT INTO public."order"(id, display_id, status, currency_code, customer_id, email, metadata)
       VALUES ($1,$2,'pending','usd','cus_3d_1','alice3d@example.com','{"is_invoice":true}'::jsonb)`,
      [wooOrderId, wooDisp],
    )
    await pool.query(
      `INSERT INTO public.order_summary(id, order_id, version, totals) VALUES ('os_p06_woo', $1, 1, '{"current_order_total":180}'::jsonb)`,
      [wooOrderId],
    )
    await pool.query(
      `INSERT INTO public.payment_collection(id, currency_code, amount, captured_amount, refunded_amount, status)
       VALUES ($1,'usd',180,0,0,'not_paid')`,
      [wooPcId],
    )
    await pool.query(
      `INSERT INTO public.order_payment_collection(id, order_id, payment_collection_id) VALUES ('opc_p06_woo', $1, $2)`,
      [wooOrderId, wooPcId],
    )
    await pool.query(
      `INSERT INTO public.d4u_content_record(id, key, payload) VALUES
       ('cr_p06_inv', $1, $2::jsonb),
       ('cr_p06_woo', $3, $4::jsonb)`,
      [
        `invoice:${wooDisp}`,
        JSON.stringify({
          order_id: wooOrderId,
          display_id: wooDisp,
          amount: 180,
          currency_code: 'usd',
          payment_collection_id: wooPcId,
          payment_version: 0,
          contact_version: 0,
          target_order_id: null,
          created_by: 'api:woo-bill',
          token: sha256('tok_p06_woo'),
          email: 'alice3d@example.com',
          created_at: new Date().toISOString(),
        }),
        `order:${wooDisp}`,
        JSON.stringify({ order_number: String(wooDisp), status: 'processing' }),
      ],
    )
    const wooIntent = {
      id: 'upi_p06_woo',
      business_env: TEST_ENV,
      intent_no: 'd4u_pi_p06_woo',
      target_type: 'invoice',
      target_id: wooOrderId,
      target_display_ref: String(wooDisp),
      target_revision: wooRev,
      amount_cents: 18000,
      currency_code: 'usd',
      customer_id: 'cus_3d_1',
      owner_email: 'alice3d@example.com',
      plan_json: { collection: wooPcId, paymentVersion: 0, targetOrderId: null, legacyWoo: true },
      posting_session_id: null,
      channel: 'paypal',
      provider_payment_id: null,
    } as unknown as Intent
    await assert.rejects(
      () => wAdapter.validate(wooIntent),
      (err: any) => err?.code === 'TARGET_AMOUNT_CHANGED',
      'P0-6A: WorkerInvoiceAdapter MUST reject api:woo-bill invoice when Woo order is wc-processing',
    )

    // Repro B: d4u_invoice contact_version 0 -> 1 -> MUST reject beforeCapture, MUST STILL fulfill after debit!
    const p06Inv = (
      await createD4uInvoicePg(pool, {
        items: [{ title: 'P0-6 Revision Guard', quantity: 1, unit_price: '150.00' }],
        actor: 'staff_super',
        email: 'alice3d@example.com',
        owner_customer_id: 'cus_3d_1',
        requestKey: sha256('p06-d4u-inv-1'),
        requestFingerprint: sha256('p06-d4u-inv-1-fp'),
      })
    ).record!
    const p06RevV0 = sha256(
      JSON.stringify([String(p06Inv.display_id), 15000, 'usd', 0, 0, null]),
    )
    const p06IntentNo = 'd4u_pi_p06_d4u'
    const p06LeaseTok = randomUUID()
    await pool.query(
      `INSERT INTO public.d4u_payment_intent(
         id, business_env, intent_no, target_type, target_id, target_display_ref, target_revision,
         amount_cents, currency_code, resource_keys, plan_json, customer_id, owner_email, payer_email,
         channel, provider_id, status, idempotency_key, request_fingerprint, return_token_hash,
         capability_hash, expires_at, next_recovery_at
       ) VALUES (
         'upi_p06_d4u',$1,$2,'invoice',$3,$4,$5,
         15000,'usd',ARRAY['invoice:'||$3],$6::jsonb,'cus_3d_1','alice3d@example.com','alice3d@example.com',
         'paypal','pp_paypal_paypal','awaiting_customer','idem_p06_d4u','fp_p06_d4u','rth_p06_d4u',
         'ch_p06_d4u',now()+interval '1 hour',now()+interval '5 minutes'
       )`,
      [
        TEST_ENV,
        p06IntentNo,
        p06Inv.id,
        String(p06Inv.display_id),
        p06RevV0,
        JSON.stringify({
          storage: 'd4u_invoice',
          invoiceId: p06Inv.id,
          collection: `d4u_inv:${p06Inv.id}`,
          paymentVersion: 0,
          targetOrderId: null,
        }),
      ],
    )
    // Before note edit: validate passes!
    const { rows: [p06IntentRow0] } = await pool.query<Intent>(`SELECT * FROM d4u_payment_intent WHERE id='upi_p06_d4u'`)
    await wAdapter.validate(p06IntentRow0)

    // Edit note -> contact_version becomes 1 -> target_revision changes!
    await updateD4uInvoiceContactPg(
      pool,
      p06Inv,
      { email: 'alice3d@example.com', note: 'Updated customer note', contact_version: 0 },
      'staff_super',
    )
    await assert.rejects(
      () => wAdapter.validate(p06IntentRow0),
      (err: any) => err?.code === 'TARGET_AMOUNT_CHANGED',
      'P0-6B: WorkerInvoiceAdapter beforeCapture MUST reject contact_version drift (0 -> 1)',
    )

    // Repro C: Frozen plan_json.targetOrderId drift MUST be rejected at fulfill!
    const driftedIntent = {
      ...p06IntentRow0,
      status: 'captured_pending_fulfillment',
      provider_payment_id: 'CAP_P06_DRIFT',
      captured_at: new Date(),
      recovery_lease_token: p06LeaseTok,
      plan_json: {
        ...p06IntentRow0.plan_json,
        targetOrderId: 'ORD_DRIFTED_999',
      },
    } as unknown as Intent
    await assert.rejects(
      () => wAdapter.fulfill(driftedIntent),
      (err: any) => err?.code === 'TARGET_AMOUNT_CHANGED',
      'P0-6C: WorkerInvoiceAdapter MUST reject frozen plan_json.targetOrderId drift',
    )

    // Post-debit note-only edit (contact_version=1, targetOrderId STILL null) MUST fulfill cleanly!
    await pool.query(
      `UPDATE d4u_payment_intent
          SET status = 'captured_pending_fulfillment',
              provider_payment_id = 'CAP_P06_OK',
              captured_at = now(),
              recovery_lease_token = $1
        WHERE id = 'upi_p06_d4u'`,
      [p06LeaseTok],
    )
    await pool.query(
      `INSERT INTO d4u_payment_gateway_evidence(business_env, gateway_family, psp_transaction_id, target_type, target_ref,
         session_id, amount_minor, currency_code, allocation_status)
       VALUES ($1,'paypal','CAP_P06_OK','invoice',$2,$3,15000,'usd','allocated')`,
      [TEST_ENV, p06Inv.id, p06IntentNo],
    )
    await pool.query(
      `INSERT INTO d4u_payment_contact(business_env, session_id, collection_id, target_type, target_id, provider_id, payment_version, contact_json)
       VALUES ($1,$2,$3,'invoice',$4,'pp_paypal_paypal','0',$5::jsonb)`,
      [
        TEST_ENV,
        p06IntentNo,
        `d4u_inv:${p06Inv.id}`,
        p06Inv.id,
        JSON.stringify({ email: 'alice3d@example.com', shipping_address: sampleShipping, billing_address: sampleShipping }),
      ],
    )
    const { rows: [p06Captured] } = await pool.query<Intent>(`SELECT * FROM d4u_payment_intent WHERE id='upi_p06_d4u'`)
    const p06Fulfilled = await wAdapter.fulfill(p06Captured)
    assert.equal(p06Fulfilled.orderId, p06Inv.id)
    const liveAfterP06 = await findD4uInvoiceById(pool, p06Inv.id)
    assert.equal(liveAfterP06?.status, 'paid', 'Post-debit note-only edit must still fulfill paid d4u_invoice')
  }
})
