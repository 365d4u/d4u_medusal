import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Pool } from 'pg'

import {
  buildD4uInvoiceOrderSnapshot,
  d4uInvoicePaymentState,
  findD4uInvoiceById,
  formatCentsToMajor,
  invoiceWriteMode,
  parseMajorToCents,
  recordD4uInvoiceManualRefundPg,
} from '../src/lib/invoice-pg'
import {
  invoiceCompatKey,
  invoicePayPath,
  invoiceRecord,
  invoiceRecordByToken,
  invoiceSharePath,
  invoiceUnifiedToken,
  updateInvoiceContact,
  validInvoiceKey,
} from '../src/lib/invoices'
import { invoiceAction } from '../src/lib/invoice-actions'
import { InvoiceAdapter } from '../src/modules/unified-payment/adapters/invoice'
import { UnifiedPaymentCore } from '../src/modules/unified-payment/core'
import type { Observation, Psp } from '../src/modules/unified-payment/types'
import { installmentFacts, invoiceSettledFact } from '../src/modules/unified-payment/payment-fact'
import { oceanFinality } from '../src/modules/payment-shared/ocean-finality'
import { recordEvidence } from '../src/modules/payment-shared/evidence'
import { fundsSchema } from '../src/modules/payment-shared/schema'
import { receiptContact } from '../src/modules/payment-shared/payment-contact'
import { denyAutomaticRefund } from '../src/modules/payment-shared/refund-guard'
import { enqueueInvoiceHolds, holdStillActive } from '../src/lib/invoice-hold-email'
import { reconcilePaidNotificationsWorker } from '../src/lib/paid-notifications'
import { reconcilePaidOrders } from '../src/modules/customer-account/reconcile-paid-orders'
import { assertPaymentCurrent, paymentLinks } from '../src/modules/customer-account/order-payment-links'
import { WooRepository } from '../src/lib/woocommerce-repository'
import { createInput } from '../src/lib/woocommerce-contract'
import { wooMobileStats } from '../src/compat/woo-mobile/analytics'
import { readOrderNotes } from '../src/compat/woo-mobile/order-notes'
import { orderSearchPredicate } from '../src/compat/woo-mobile/order-search'
import { listPaymentBills } from '../src/lib/payment-bills-query'
import { paymentBillDetail } from '../src/lib/payment-bills-detail'
import { getCliPayInvoiceRow, listCliPayInvoices } from '../src/lib/catalog-cli/pay-query'
import { GET as getAnomalies } from '../src/api/admin/payment-reconciliation/anomalies/route'
import { GET as getCapabilities } from '../src/api/store/payments/capabilities/route'
import { isCustomerLiveChatEligible } from '../src/modules/customer-account/live-chat-eligibility'
import { readStoreOrders } from '../src/modules/customer-account/store-orders'
import { accountDatabase } from '../src/modules/customer-account/database'
import { workerReaders } from '../src/lib/tracking/worker-readers'
import { database } from '../src/modules/payment-shared/security'
import { assertMigrationsCurrent, getMigrationStatus, runMigrations } from '../src/shared/db-migrate'

const MIGRATIONS_DIR = resolve(__dirname, '../src/db/migrations')
const TEST_ENV = 'test'
const TEST_ORIGIN = 'https://testmedusa.365d4u.com'
const TEST_SECRET = 'step3a-secret-key-0123456789abcdef0123456789abcdef'

interface PgCluster {
  url: string
  emptyUrl: string
  stop: () => void
}

function startIsolatedPg17(): PgCluster {
  const dir = mkdtempSync(join(tmpdir(), 'step3a-pg17-'))
  const dataDir = join(dir, 'data')
  const sockDir = join(dir, 'sock')
  execFileSync('mkdir', ['-p', sockDir])
  // Pick a random high port to avoid collisions.
  const port = 25000 + Math.floor(Math.random() * 15000)
  execFileSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], {
    stdio: 'pipe',
  })
  execFileSync(
    'pg_ctl',
    [
      '-D', dataDir,
      '-l', join(dir, 'pg.log'),
      '-o', `-p ${port} -k ${sockDir} -h 127.0.0.1 -F`,
      'start',
    ],
    { stdio: 'pipe' },
  )
  execFileSync('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', 'step3a_main'], { stdio: 'pipe' })
  execFileSync('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', 'step3a_empty'], { stdio: 'pipe' })
  return {
    url: `postgres://postgres@127.0.0.1:${port}/step3a_main`,
    emptyUrl: `postgres://postgres@127.0.0.1:${port}/step3a_empty`,
    stop: () => {
      try {
        execFileSync('pg_ctl', ['-D', dataDir, '-m', 'immediate', 'stop'], { stdio: 'pipe' })
      } catch {
        // Ignore teardown errors
      }
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

async function seedBaseSchema(pool: Pool) {
  await pool.query(`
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
    CREATE TABLE public.customer_address (
      id text PRIMARY KEY,
      customer_id text,
      first_name text,
      last_name text,
      city text,
      province text,
      postal_code text,
      country_code text,
      phone text,
      is_default_billing boolean DEFAULT false,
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
    CREATE TABLE public.order_cart (
      order_id text, cart_id text, deleted_at timestamptz
    );
    CREATE TABLE public.cart (
      id text PRIMARY KEY, email text, customer_id text, completed_at timestamptz, deleted_at timestamptz
    );
    CREATE TABLE public.d4u_storefront_checkout_attempt (
      id text PRIMARY KEY, cart_id text, payment_session_id text, payment_collection_id text,
      customer_id text, order_id text, state text, recovery_status text, failure_code text,
      amount_major text, currency_code text, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );

    -- Unified payment & shared evidence/contact tables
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

    -- Customer account, unified orders & notification tables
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
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.d4u_flow_order_staging (
      id text PRIMARY KEY,
      flow_cus_id text,
      flow_email_normalized text,
      flow_product_no text,
      audit_bucket text,
      link_source text,
      linked_customer_id text,
      issue_flags jsonb DEFAULT '[]'::jsonb,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.d4u_flow_customer_email (
      id text PRIMARY KEY,
      flow_cus_id text,
      email_normalized text,
      email_status text,
      linked_customer_id text,
      crm_id text
    );
    CREATE TABLE public.d4u_flow_customer_staging (
      flow_cus_id text PRIMARY KEY,
      crm_id text
    );
    CREATE TABLE public.d4u_order (
      id text PRIMARY KEY,
      order_no text NOT NULL UNIQUE,
      legacy_order_no text,
      medusa_order_id text,
      customer_no text,
      origin text NOT NULL DEFAULT 'website_admin',
      fulfillment_mode text NOT NULL DEFAULT 'bespoke',
      title text NOT NULL DEFAULT 'Custom Piece',
      status text NOT NULL DEFAULT 'active',
      is_test boolean NOT NULL DEFAULT false,
      currency_code text NOT NULL DEFAULT 'usd',
      minor_digits integer NOT NULL DEFAULT 2,
      product_total_cents bigint NOT NULL DEFAULT 0,
      shipping_fee_cents bigint NOT NULL DEFAULT 0,
      adjustment_cents bigint NOT NULL DEFAULT 0,
      grand_total_cents bigint NOT NULL DEFAULT 0,
      total_paid_cents bigint NOT NULL DEFAULT 0,
      paid_ratio_bps integer NOT NULL DEFAULT 0,
      current_stage text,
      sketch_at timestamptz, cad_at timestamptz, production_at timestamptz, ready_at timestamptz,
      shipping_at timestamptz, delivered_at timestamptz,
      shipping_carrier text, tracking_number text, preview_url text,
      line_items jsonb,
      spec_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      detail_json jsonb NOT NULL DEFAULT '{"payment_basis":"links"}'::jsonb,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );
    CREATE TABLE public.d4u_order_source (
      id text PRIMARY KEY,
      source_system text NOT NULL,
      source_key text NOT NULL,
      order_id text NOT NULL,
      legacy_id text,
      legacy_order_no text
    );
    CREATE TABLE public.d4u_order_stage_media (
      id text PRIMARY KEY, order_id text, source_system text DEFAULT 'website_admin', legacy_staging_id text,
      order_no text, gallery_kind text, version_no integer, media_type text, media_role text, media_url text,
      crop_index integer, sort_order integer DEFAULT 0, captured_at timestamptz, snapshot_at timestamptz,
      stage_version_id text, uploaded_by text, is_visible boolean DEFAULT true
    );
    CREATE TABLE public.d4u_order_stage_version (
      id text PRIMARY KEY, order_id text, stage_bucket text, version_no integer,
      revision_note text, created_by text, created_at timestamptz DEFAULT now()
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
      id text PRIMARY KEY, order_no text, medusa_order_id text, customer_id text, status text DEFAULT 'active',
      currency_code text DEFAULT 'usd', product_total_cents bigint DEFAULT 0, shipping_fee_cents bigint DEFAULT 0,
      paid_total_cents bigint DEFAULT 0, refunded_total_cents bigint DEFAULT 0, source text, spec_json jsonb DEFAULT '{}'::jsonb,
      version bigint NOT NULL DEFAULT 1, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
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
      id text PRIMARY KEY, payment_intent_id text, tranche_id text, provider_refund_id text, provider_family text,
      amount_cents bigint, currency_code text DEFAULT 'usd', status text, completed_at timestamptz,
      metadata_json jsonb DEFAULT '{}'::jsonb, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_shipping_fee_bill (
      id text PRIMARY KEY, paid_payment_card_id text, provider_payment_id text, provider text, customer_id text,
      paid_total_cents bigint, currency_code text DEFAULT 'usd', status text, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_custom_outbox_event (
      id text PRIMARY KEY, event_key text, aggregate_id text, event_type text, updated_at timestamptz DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE public.d4u_notification_cursor (
      business_env text NOT NULL, job text NOT NULL, last_at timestamptz, last_id text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (business_env, job)
    );
    CREATE TABLE public.d4u_notification_review (
      business_env text NOT NULL, job text NOT NULL, source_id text NOT NULL, revision text NOT NULL,
      reason text, state text, attempts integer DEFAULT 1, next_at timestamptz, updated_at timestamptz DEFAULT now(),
      PRIMARY KEY (business_env, job, source_id, revision)
    );
    CREATE TABLE public.d4u_live_chat_outbound_delivery (
      id text PRIMARY KEY, medusa_customer_id text, status text
    );
    CREATE TABLE public.d4u_chat_notice_link (
      id text PRIMARY KEY, medusa_customer_id text, revoked_at timestamptz
    );
    CREATE TABLE public.product (
      id text PRIMARY KEY, handle text, status text, metadata jsonb NOT NULL DEFAULT '{}'::jsonb, deleted_at timestamptz
    );
    CREATE TABLE public.product_sales_channel (
      product_id text, sales_channel_id text, deleted_at timestamptz
    );
    CREATE TABLE public.sales_channel (
      id text PRIMARY KEY, is_disabled boolean DEFAULT false, deleted_at timestamptz
    );
  `)
  // Install exact production fundsSchema (d4u_payment_gateway_evidence has NO id column; P0-1)
  for (const ddl of fundsSchema) {
    await pool.query(ddl)
  }
}

const sampleContact = {
  email: 'payer@example.com',
  shipping_address: {
    first_name: 'Alice',
    last_name: 'Chen',
    address_1: '123 Diamond Way',
    city: 'Los Angeles',
    province: 'CA',
    postal_code: '90001',
    country_code: 'us',
    phone: '+13105552345',
  },
  billing_address: {
    first_name: 'Alice',
    last_name: 'Chen',
    address_1: '123 Diamond Way',
    city: 'Los Angeles',
    province: 'CA',
    postal_code: '90001',
    country_code: 'us',
    phone: '+13105552345',
  },
}

async function seedD4uInvoice(
  pool: Pool,
  opts: {
    id?: string
    displayId: number
    amountCents: number
    origin?: 'manual' | 'crm' | 'woo_mobile' | 'woo_migrated'
    createdBy?: string
    recipientEmail?: string
    targetOrderId?: string | null
    ownerCustomerId?: string | null
    wooMobileStaffId?: string | null
    crmRef?: string | null
    note?: string
    title?: string
    metadata?: Record<string, unknown>
    completedAt?: Date | null
  },
) {
  const id = opts.id ?? 'inv_' + randomBytes(12).toString('hex')
  const token = randomBytes(32).toString('hex')
  const reqKey = createHash('sha256').update('req:' + id).digest('hex')
  const reqFp = createHash('sha256').update('fp:' + id).digest('hex')
  await pool.query(
    `INSERT INTO public.d4u_invoice (
       id, business_env, display_id, payment_target_id, access_token,
       status, currency_code, amount_cents, captured_cents, refunded_cents,
       origin, created_by, owner_customer_id, target_order_id,
       recipient_email, note, customer_note, invoice_email_enabled,
       request_key, request_fingerprint, woo_mobile_staff_id, crm_ref,
       metadata_json, completed_at
     ) VALUES (
       $1, $2, $3, $1, $4,
       'unpaid', 'usd', $5, 0, 0,
       $6, $7, $8, $9,
       $10, $11, $11, true,
       $12, $13, $14, $15,
       $16::jsonb, $17
     )`,
    [
      id,
      TEST_ENV,
      opts.displayId,
      token,
      opts.amountCents,
      opts.origin ?? 'manual',
      opts.createdBy ?? 'staff_alice',
      opts.ownerCustomerId ?? null,
      opts.targetOrderId ?? null,
      opts.recipientEmail ?? 'recipient@example.com',
      opts.note ?? 'Custom ring invoice',
      reqKey,
      reqFp,
      opts.wooMobileStaffId ?? null,
      opts.crmRef ?? null,
      JSON.stringify(opts.metadata ?? {}),
      opts.completedAt ?? null,
    ],
  )
  await pool.query(
    `INSERT INTO public.d4u_invoice_item (id, invoice_id, sort_order, title, quantity, unit_price_cents)
     VALUES ($1, $2, 0, $3, 1, $4)`,
    ['invi_' + randomBytes(10).toString('hex'), id, opts.title ?? '18K Custom Diamond Ring', opts.amountCents],
  )
  return { id, displayId: opts.displayId, token }
}

test('Step 3A adversarial integration suite on isolated PG17', async t => {
  const cluster = startIsolatedPg17()
  const prevEnv = { ...process.env }
  Object.assign(process.env, {
    DATABASE_URL: cluster.url,
    BUSINESS_ENVIRONMENT: TEST_ENV,
    STOREFRONT_URL: TEST_ORIGIN,
    COOKIE_SECRET: TEST_SECRET,
    PAYPAL_ENABLED: 'true',
    OCEAN_ENABLED: 'true',
    APPLEPAY_ENABLED: 'true',
    KLARNA_ENABLED: 'true',
    AFTERPAY_ENABLED: 'true',
    OCEAN_LIMIT_ENABLED: 'false',
    UNIFIED_PAYMENT_INVOICE_ENABLED: 'true',
    PAID_NOTIFICATIONS_ENABLED: 'true',
    PAID_NOTIFICATIONS_START_AT: '2025-01-01T00:00:00Z',
    PAID_NOTIFICATIONS_EMAIL: 'ops@365d4u.top',
    PAID_NOTIFICATIONS_QUEUE: 'order_paid_test',
    PAID_NOTIFICATIONS_DELIVERY_ENGINE: 'direct',
    CUSTOMER_PAID_EMAIL_START_AT: '2025-01-01T00:00:00Z',
    INVOICE_EMAIL_ENABLED: 'true',
    INVOICE_EMAIL_DELIVERY_ENGINE: 'direct',
    PAID_ORDER_PROJECTION_ENABLED: 'true',
    ACCOUNT_ORDER_MASTER_ENABLED: 'true',
    LIVE_CHAT_REQUIRE_ORDER_ENABLED: 'true',
    D4U_INVOICE_WRITE_MODE: 'off',
  })

  const emptyPool = new Pool({ connectionString: cluster.emptyUrl })
  const mainPool = database(cluster.url)

  t.after(async () => {
    await emptyPool.end()
    await mainPool.end()
    for (const k of Object.keys(process.env)) {
      if (!(k in prevEnv)) delete process.env[k]
    }
    Object.assign(process.env, prevEnv)
    cluster.stop()
  })

  // 1. Empty-DB SQL migration smoke + idempotency + assertMigrationsCurrent
  await t.test('1. packages/db-migrate runs cleanly on empty DB and full DB, idempotent & tamper-guarded', async () => {
    const statusBefore = await getMigrationStatus(emptyPool, { dir: MIGRATIONS_DIR })
    assert.ok(statusBefore.pending.includes('20270101095500'))
    await assert.rejects(() => assertMigrationsCurrent(emptyPool, { dir: MIGRATIONS_DIR, allowMissingBaseline: true }), /Missing public\.d4u_schema_migrations|Schema outdated/)

    const applied = await runMigrations(emptyPool, { dir: MIGRATIONS_DIR })
    assert.ok(applied.includes('20270101095500'))
    await assertMigrationsCurrent(emptyPool, { dir: MIGRATIONS_DIR })
    // Re-running is strictly idempotent (0 pending)
    const rerun = await runMigrations(emptyPool, { dir: MIGRATIONS_DIR })
    assert.deepEqual(rerun, [])

    const tables = await emptyPool.query(
      `SELECT to_regclass('public.d4u_invoice') IS NOT NULL AS inv,
              to_regclass('public.d4u_invoice_item') IS NOT NULL AS item,
              to_regclass('public.d4u_invoice_refund') IS NOT NULL AS ref,
              to_regclass('public.order_display_id_seq') IS NOT NULL AS seq`,
    )
    assert.deepEqual(tables.rows[0], { inv: true, item: true, ref: true, seq: true })

    // Now seed full schema in mainPool (with production fundsSchema: NO id column on d4u_payment_gateway_evidence)
    await seedBaseSchema(mainPool)

    // P0-1 check: confirm d4u_payment_gateway_evidence matches production schema (no id column)
    const evIdCol = await mainPool.query(
      `SELECT attname FROM pg_attribute WHERE attrelid = to_regclass('public.d4u_payment_gateway_evidence') AND attname = 'id' AND attnum > 0 AND NOT attisdropped`,
    )
    assert.equal(evIdCol.rows.length, 0, 'd4u_payment_gateway_evidence must match production fundsSchema without id column')

    // P0-5 check: run migration SQL inside a dry-run transaction and verify ZERO lock on active d4u_invoice_audit
    const migrationSql = readFileSync(join(MIGRATIONS_DIR, '20270101095500_invoice_create_tables.sql'), 'utf8')
    const lockClient = await mainPool.connect()
    try {
      await lockClient.query('BEGIN')
      await lockClient.query(migrationSql)
      const { rows: auditLocks } = await lockClient.query(
        `SELECT mode FROM pg_locks
          WHERE pid = pg_backend_pid() AND relation = to_regclass('public.d4u_invoice_audit')`,
      )
      assert.equal(auditLocks.length, 0, `Migration must acquire ZERO locks on active d4u_invoice_audit, got: ${JSON.stringify(auditLocks)}`)
      const { rows: fkStatus } = await lockClient.query(
        `SELECT conname, convalidated FROM pg_constraint
          WHERE conname IN ('fk_d4u_invoice_target_order','fk_d4u_invoice_paid_intent')
          ORDER BY conname`,
      )
      assert.deepEqual(fkStatus, [
        { conname: 'fk_d4u_invoice_paid_intent', convalidated: false },
        { conname: 'fk_d4u_invoice_target_order', convalidated: false },
      ])
      await lockClient.query('ROLLBACK')
    } finally {
      lockClient.release()
    }

    const mainApplied = await runMigrations(mainPool, { dir: MIGRATIONS_DIR })
    assert.ok(mainApplied.includes('20270101095500'))
    await assertMigrationsCurrent(mainPool, { dir: MIGRATIONS_DIR })
    assert.deepEqual(await runMigrations(mainPool, { dir: MIGRATIONS_DIR }), [])

    const fks = await mainPool.query(
      `SELECT conname FROM pg_constraint WHERE conname IN ('fk_d4u_invoice_target_order','fk_d4u_invoice_paid_intent') ORDER BY conname`,
    )
    assert.deepEqual(fks.rows.map(r => r.conname), ['fk_d4u_invoice_paid_intent', 'fk_d4u_invoice_target_order'])
    const auditCol = await mainPool.query(
      `SELECT attname FROM pg_attribute WHERE attrelid = to_regclass('public.d4u_invoice_audit') AND attname = 'invoice_id'`,
    )
    assert.equal(auditCol.rows.length, 0, 'Migration must not ALTER active d4u_invoice_audit')
  })

  // 2. Fixed-point decimal parsing & Step 3A write mode default
  await t.test('2. Fixed-point parseMajorToCents (19.99 === 1999) and default write mode OFF', () => {
    assert.equal(parseMajorToCents('19.99'), 1999)
    assert.equal(parseMajorToCents('1250.5'), 125050)
    assert.equal(parseMajorToCents('0.01'), 1)
    assert.equal(parseMajorToCents('1000000.00'), 100000000)
    assert.equal(formatCentsToMajor(1999), '19.99')
    assert.throws(() => parseMajorToCents('19.999'))
    assert.throws(() => parseMajorToCents('0'))
    assert.throws(() => parseMajorToCents('-1.00'))

    const crm = createInput({ name: 'Custom Pendant', amount: '19.99', crm_id: '9981' })
    assert.equal(crm.amount_cents, 1999)
    assert.equal(crm.amount, 19.99)

    assert.equal(invoiceWriteMode({}), 'off')
    assert.equal(invoiceWriteMode({ D4U_INVOICE_WRITE_MODE: 'off' }), 'off')
    assert.equal(invoiceWriteMode({ D4U_INVOICE_WRITE_MODE: 'channels' }), 'channels')
    assert.equal(invoiceWriteMode({ D4U_INVOICE_WRITE_MODE: 'all' }), 'all')
  })

  // Seed shared customer + d4u_order + legacy Medusa invoice for dual-read tests
  await mainPool.query(`INSERT INTO public.customer (id, email, has_account) VALUES ('cus_alice', 'alice@example.com', true)`)
  await mainPool.query(`INSERT INTO public.d4u_customer_profile (customer_no, status) VALUES ('CUS-0001', 'active')`)
  await mainPool.query(
    `INSERT INTO public.d4u_customer_identity (id, customer_no, medusa_customer_id, email_normalized, status)
     VALUES ('cid_1', 'CUS-0001', 'cus_alice', 'alice@example.com', 'active')`,
  )
  await mainPool.query(
    `INSERT INTO public.d4u_order (id, order_no, customer_no, origin, fulfillment_mode, title, status, product_total_cents, shipping_fee_cents, grand_total_cents, total_paid_cents)
     VALUES ('ORD_STEP3A_1', 'CD202701001', 'CUS-0001', 'website_admin', 'bespoke', 'Bespoke Diamond Ring', 'active', 100000, 5000, 105000, 50000)`,
  )
  // Legacy Medusa invoice #200101
  const legacyToken = 'a'.repeat(64)
  await mainPool.query(
    `INSERT INTO public."order" (id, display_id, status, customer_id, email, currency_code, metadata)
     VALUES ('order_legacy_200101', 200101, 'pending', 'cus_alice', 'legacy@example.com', 'usd', '{"is_invoice":true,"invoice_created_by":"staff_alice"}')`,
  )
  await mainPool.query(
    `INSERT INTO public.order_summary (id, order_id, version, totals) VALUES ('os_1', 'order_legacy_200101', 1, '{"current_order_total":250}')`,
  )
  await mainPool.query(
    `INSERT INTO public.payment_collection (id, amount, currency_code, status) VALUES ('pc_legacy_1', 250, 'usd', 'not_paid')`,
  )
  await mainPool.query(
    `INSERT INTO public.order_payment_collection (order_id, payment_collection_id) VALUES ('order_legacy_200101', 'pc_legacy_1')`,
  )
  await mainPool.query(
    `INSERT INTO public.d4u_content_record (id, key, payload) VALUES ('inv_rec_1', 'invoice:200101', $1::jsonb)`,
    [JSON.stringify({
      order_id: 'order_legacy_200101', display_id: 200101, token: legacyToken, payment_collection_id: 'pc_legacy_1',
      amount: 250, currency_code: 'usd', created_by: 'staff_alice', email: 'legacy@example.com',
      note: 'Legacy note', customer_note: 'Legacy note', items: [{ title: 'Legacy Ring', quantity: 1, unit_price: 250 }],
      created_at: '2026-12-15T00:00:00Z',
    })],
  )

  // Strict zero-Medusa scope: explodes if d4u_invoice code path ever calls query.graph or Modules.PAYMENT!
  const zeroMedusaScope: any = {
    resolve(name: string) {
      if (name === 'logger') return { debug() {}, info() {}, warn() {}, error() {} }
      throw new Error(`FORBIDDEN_MEDUSA_SCOPE_CALL:${name}`)
    },
  }

  // 3. Mixed legacy + d4u_invoice dual-read & fail-closed display_id collision
  await t.test('3. Dual-read resolves both legacy Medusa invoice and d4u_invoice; display_id conflict fails closed', async () => {
    const inv = await seedD4uInvoice(mainPool, {
      displayId: 200201,
      amountCents: 55000,
      origin: 'manual',
      createdBy: 'staff_alice',
      recipientEmail: 'recipient@example.com',
      targetOrderId: 'ORD_STEP3A_1',
      ownerCustomerId: 'cus_alice',
      title: 'Balance Payment for CD202701001',
    })

    const legacyFound = await invoiceRecord('200101', legacyToken)
    assert.equal(legacyFound.order_id, 'order_legacy_200101')

    const pgFound = await invoiceRecord('200201')
    assert.equal(pgFound.order_id, inv.id)
    assert.equal(pgFound.storage_backend, 'd4u_invoice')

    // Token isomorphism: /pay/inv_... & /payit/200201/wc_order_...
    const unifiedTok = invoiceUnifiedToken({ display_id: inv.displayId, token: inv.token })
    const compatKey = invoiceCompatKey(inv.token)
    assert.equal(invoicePayPath({ display_id: inv.displayId, token: inv.token }), `/pay/${unifiedTok}`)
    assert.equal(invoiceSharePath({ display_id: inv.displayId, token: inv.token }), `/payit/200201/${compatKey}`)
    assert.equal(validInvoiceKey(pgFound, unifiedTok), true)
    assert.equal(validInvoiceKey(pgFound, compatKey), true)

    const byToken = await invoiceRecordByToken(unifiedTok)
    assert.equal(byToken.order_id, inv.id)

    // Seed a display_id collision across both tables -> fail-closed 409!
    await seedD4uInvoice(mainPool, { displayId: 200999, amountCents: 1000 })
    await mainPool.query(
      `INSERT INTO public."order" (id, display_id, status, email, currency_code, metadata)
       VALUES ('order_collide_200999', 200999, 'pending', 'x@example.com', 'usd', '{"is_invoice":true}')`,
    )
    await mainPool.query(
      `INSERT INTO public.d4u_content_record (id, key, payload)
       VALUES ('inv_collide_200999', 'invoice:200999', '{"order_id":"order_collide_200999","display_id":200999,"token":"${'f'.repeat(64)}","amount":10,"currency_code":"usd"}')`,
    )
    await assert.rejects(() => invoiceRecord('200999'), /conflict/i)
    const wooRepo = new WooRepository(zeroMedusaScope, mainPool)
    await assert.rejects(() => wooRepo.summaries(['200999']), (err: any) => err?.code === 'woocommerce_order_id_conflict' && err?.status === 409)

    // Clean up colliding row so subsequent list tests are unaffected
    await mainPool.query(`UPDATE public.d4u_invoice SET deleted_at = now() WHERE display_id = 200999`)
    await mainPool.query(`UPDATE public."order" SET deleted_at = now() WHERE display_id = 200999`)
    await mainPool.query(`UPDATE public.d4u_content_record SET deleted_at = now() WHERE key = 'invoice:200999'`)
  })

  // 4. d4u_invoice atomic settlement (0 postLocally, pure numeric display_ref, P0-02 UNIFIED_PAYMENT_INVOICE_ENABLED=false safeguard)
  await t.test('4. d4u_invoice settles atomically with 0 postLocally, pure numeric display_ref, and survives UNIFIED_PAYMENT_INVOICE_ENABLED=false', async () => {
    const rec = await invoiceRecord('200201')
    const unifiedTok = invoiceUnifiedToken(rec)
    const compatKey = invoiceCompatKey(rec.token)

    // P0-2: Misconfigure UNIFIED_PAYMENT_INVOICE_ENABLED=false!
    process.env.UNIFIED_PAYMENT_INVOICE_ENABLED = 'false'

    // Global capabilities (no ?number) and legacy Medusa invoice (?number=200101) MUST report invoice=false
    // so legacy Medusa invoices & rollback-created invoices never get misrouted to unified 404!
    let capGlobal: any
    await getCapabilities({ query: {} } as any, {
      setHeader() {},
      json(body: any) { capGlobal = body; return this },
    } as any)
    assert.equal(capGlobal.invoice, false, 'global capabilities must stay false when flag is false')
    assert.equal(capGlobal.force_invoice, undefined)

    let capLegacy: any
    await getCapabilities({ query: { number: '200101' } } as any, {
      setHeader() {},
      json(body: any) { capLegacy = body; return this },
    } as any)
    assert.equal(capLegacy.invoice, false, 'legacy Medusa invoice must stay on legacy path when flag is false')
    assert.equal(capLegacy.force_invoice, undefined)

    // Per-invoice capabilities for d4u_invoice #200201 MUST report invoice=true & force_invoice=true!
    let capD4uUnpaid: any
    await getCapabilities({ query: { number: '200201' } } as any, {
      setHeader() {},
      json(body: any) { capD4uUnpaid = body; return this },
    } as any)
    assert.equal(capD4uUnpaid.invoice, true, 'd4u_invoice capabilities must force invoice=true')
    assert.equal(capD4uUnpaid.force_invoice, true)

    let nextInspect: Observation = {
      kind: 'captured',
      capture: {
        provider_payment_id: 'PAYPAL_CAP_200201',
        captured_amount_cents: 55000,
        currency_code: 'usd',
        payment_method: 'paypal',
        captured_at: '2027-01-01T10:00:00.000Z',
      },
    }

    const fakePsp: Psp = {
      async channels() { return ['paypal', 'ocean_card', 'applepay_hosted', 'klarna', 'afterpay'] },
      async config() { return { version: 1, environmentSnapshot: { env: 'test' } } },
      async start(intent) {
        return {
          session: { id: 'PP_ORD_' + intent.id.slice(-8), provider: 'paypal_ppcp' } as any,
          action: { type: 'redirect_url', url: 'https://paypal.example/approve/' + intent.id.slice(-8), provider_order_id: 'PP_ORD_' + intent.id.slice(-8) } as any,
        }
      },
      async inspect(_intent, opts) {
        if (opts.beforeCapture) await opts.beforeCapture()
        return nextInspect
      },
    }

    let publishedIntents: string[] = []
    const core = new UnifiedPaymentCore({
      pool: mainPool,
      secret: TEST_SECRET,
      gateway: fakePsp,
      adapter: () => new InvoiceAdapter(zeroMedusaScope, mainPool),
      publish: async i => { publishedIntents.push(i.id) },
    })

    // Resolve via BOTH /pay/inv_... and /payit/200201/wc_order_... while UNIFIED_PAYMENT_INVOICE_ENABLED=false!
    const q1 = await core.resolve({ version: 1, target: { kind: 'invoice', token: unifiedTok } })
    assert.equal(q1.display_ref, '200201', 'display_ref must be pure positive integer string (P0-08)')
    assert.equal(q1.amount_cents, 55000)
    assert.equal(q1.invoice?.status, 'unpaid')

    const q2 = await core.resolve({ version: 1, target: { kind: 'legacy_invoice', number: '200201', key: compatKey } })
    assert.equal(q2.display_ref, '200201')
    assert.equal(q2.invoice?.payment_path, `/pay/${unifiedTok}`)

    // Legacy Medusa invoice 200101 is still disabled on unified core when UNIFIED_PAYMENT_INVOICE_ENABLED=false
    await assert.rejects(
      () => core.resolve({ version: 1, target: { kind: 'legacy_invoice', number: '200101', key: invoiceCompatKey(legacyToken) } }),
      (e: any) => e?.status === 404,
    )
    // Wrong key for d4u_invoice 200201 is STILL strictly rejected
    await assert.rejects(
      () => core.resolve({ version: 1, target: { kind: 'legacy_invoice', number: '200201', key: 'wc_order_wrongkeywrongkey' } }),
      (e: any) => e?.status === 404 || e?.status === 403 || e?.type === 'not_found',
    )

    // Create intent and capture/fulfill on d4u_invoice with ZERO Medusa calls!
    const created = await core.create(
      {
        version: 1,
        target: { kind: 'invoice', token: unifiedTok },
        channel: 'paypal',
        platform: 'web',
        amount_cents: 55000,
        currency_code: 'usd',
        target_revision: q1.target_revision,
        contact: sampleContact,
      },
      'idem-step3a-200201-01',
    )
    assert.equal(created.status, 'awaiting_customer')
    assert.ok(created.return_token)

    // Restore flag for remaining tests
    process.env.UNIFIED_PAYMENT_INVOICE_ENABLED = 'true'

    const confirmed = await core.confirm({
      version: 1,
      intent_id: created.ref,
      return_token: created.return_token!,
      platform: 'web',
    })
    assert.equal(confirmed.status, 'settled')
    assert.equal(confirmed.receipt?.order_id, rec.id)
    assert.equal(confirmed.receipt?.display_ref, '200201')
    assert.equal(publishedIntents.length, 1)

    // Verify ZERO Medusa native payment rows written (0 postLocally!)
    const nativeCounts = await mainPool.query(
      `SELECT (SELECT count(*)::int FROM payment_session) AS ps,
              (SELECT count(*)::int FROM payment) AS pay,
              (SELECT count(*)::int FROM capture) AS cap,
              (SELECT count(*)::int FROM order_transaction) AS tx`,
    )
    assert.deepEqual(nativeCounts.rows[0], { ps: 0, pay: 0, cap: 0, tx: 0 })

    // Verify d4u_invoice settled atomically + d4u_order_payment_link + d4u_order refreshed + audit recorded
    const updatedInv = await findD4uInvoiceById(mainPool, rec.id)
    assert.equal(updatedInv?.status, 'paid')
    assert.equal(updatedInv?.captured_cents, 55000)
    assert.equal(updatedInv?.paid_intent_id, created.ref)
    assert.equal(updatedInv?.paid_transaction_id, 'PAYPAL_CAP_200201')
    assert.equal(updatedInv?.payer_email, 'payer@example.com')

    const settledFact = await invoiceSettledFact(mainPool, created.ref)
    assert.equal(settledFact?.order_id, rec.id)
    assert.equal(settledFact?.transaction_id, 'PAYPAL_CAP_200201')

    const orderRow = await mainPool.query(`SELECT total_paid_cents::text FROM d4u_order WHERE id = 'ORD_STEP3A_1'`)
    assert.equal(orderRow.rows[0].total_paid_cents, '55000') // Links basis replaced snapshot or summed cleanly

    // P0-06: assertPaymentCurrent MUST pass with ZERO 409 PAYMENT_REVIEW_REQUIRED!
    await assertPaymentCurrent(mainPool, 'ORD_STEP3A_1', '55000')

    const links = await paymentLinks(mainPool, { order: 'ORD_STEP3A_1' })
    assert.equal(links.length, 1)
    assert.equal(links[0].invoice_ref, '200201')
    assert.equal(links[0].delta_cents, '55000')

    const auditRows = await mainPool.query(
      `SELECT operation, event_key, after_value->>'id' AS inv_id FROM public.d4u_invoice_audit WHERE invoice_number = '200201'`,
    )
    assert.equal(auditRows.rows.length, 1)
    assert.equal(auditRows.rows[0].operation, 'PAYMENT_CAPTURED')
    assert.equal(auditRows.rows[0].inv_id, rec.id)
    assert.equal(auditRows.rows[0].event_key, 'invoice-paid:' + created.ref)

    // P0-2 (paid d4u_invoice): even AFTER #200201 is paid and UNIFIED_PAYMENT_INVOICE_ENABLED=false,
    // capabilities?number=200201 MUST still return force_invoice=true so /payit/200201/irt_... keeps working!
    process.env.UNIFIED_PAYMENT_INVOICE_ENABLED = 'false'
    let capD4uPaid: any
    await getCapabilities({ query: { number: '200201' } } as any, {
      setHeader() {},
      json(body: any) { capD4uPaid = body; return this },
    } as any)
    assert.equal(capD4uPaid.invoice, true)
    assert.equal(capD4uPaid.force_invoice, true)
    process.env.UNIFIED_PAYMENT_INVOICE_ENABLED = 'true'
  })

  // 5. 4-way concurrency race + cross-channel double debit conflict protection
  await t.test('5. 4-way concurrency race converges cleanly & second cross-channel debit lands in unallocated_extra_capture', async () => {
    const inv = await seedD4uInvoice(mainPool, {
      displayId: 200202,
      amountCents: 30000,
      origin: 'manual',
      createdBy: 'staff_alice',
      title: 'Concurrency Ring',
    })
    const tok = invoiceUnifiedToken({ display_id: inv.displayId, token: inv.token })
    const fakePsp: Psp = {
      async channels() { return ['ocean_card', 'paypal'] },
      async config() { return { version: 1 } },
      async start(i) {
        return {
          session: { id: 'OC_SESS_' + i.id.slice(-8), provider: 'ocean_card' } as any,
          action: { type: 'redirect_url', url: 'https://secure.oceanpayment.com/pay', provider_order_id: 'OC_SESS_' + i.id.slice(-8) } as any,
        }
      },
      async inspect() {
        return {
          kind: 'captured',
          capture: {
            provider_payment_id: 'OC_TX_200202',
            captured_amount_cents: 30000,
            currency_code: 'usd',
            payment_method: 'Credit Card',
            captured_at: '2027-01-01T10:05:00.000Z',
          },
        }
      },
    }
    const core = new UnifiedPaymentCore({
      pool: mainPool,
      secret: TEST_SECRET,
      gateway: fakePsp,
      adapter: () => new InvoiceAdapter(zeroMedusaScope, mainPool),
      publish: async () => {},
    })
    const q = await core.resolve({ version: 1, target: { kind: 'invoice', token: tok } })
    const created = await core.create(
      {
        version: 1,
        target: { kind: 'invoice', token: tok },
        channel: 'ocean_card',
        platform: 'web',
        amount_cents: 30000,
        currency_code: 'usd',
        target_revision: q.target_revision,
        contact: sampleContact,
      },
      'idem-step3a-200202-01',
    )
    const { rows: [intentRow] } = await mainPool.query(`SELECT intent_no, gateway_order_no FROM d4u_payment_intent WHERE id = $1`, [created.ref])
    const notice = {
      provider: 'ocean_card',
      body: { order_number: intentRow.gateway_order_no ?? intentRow.intent_no, payment_id: 'OC_TX_200202', payment_status: '1' },
    } as any

    // 4-way concurrent race: return confirm x2 + webhook x2 + sweep
    const results = await Promise.all([
      core.confirm({ version: 1, intent_id: created.ref, return_token: created.return_token!, platform: 'web' }),
      core.confirm({ version: 1, intent_id: created.ref, return_token: created.return_token!, platform: 'web' }),
      core.handleOceanWebhook(notice),
      core.handleOceanWebhook(notice),
      core.sweep(false).then(() => null),
    ])
    const nonNull = results.filter((r): r is NonNullable<typeof r> => Boolean(r))
    assert.ok(nonNull.some(r => r.status === 'settled'), 'at least one racer settles the intent')
    for (const r of nonNull) {
      assert.ok(['settled', 'captured_pending_fulfillment'].includes(r.status), `unexpected race status: ${r.status}`)
    }
    const { rows: [finalIntent] } = await mainPool.query(`SELECT status FROM d4u_payment_intent WHERE id = $1`, [created.ref])
    assert.equal(finalIntent.status, 'settled')
    const settledInv = await findD4uInvoiceById(mainPool, inv.id)
    assert.equal(settledInv?.status, 'paid')
    assert.equal(settledInv?.captured_cents, 30000)
    const evCount = await mainPool.query(
      `SELECT count(*)::int AS n FROM d4u_payment_gateway_evidence WHERE target_ref = $1 AND allocation_status = 'allocated'`,
      [inv.id],
    )
    assert.equal(evCount.rows[0].n, 1)

    // Cross-channel second debit arrives via PayPal -> must be quarantined as unallocated_extra_capture (NOT double-credited!)
    const extraStatus = await recordEvidence(mainPool, {
      family: 'paypal',
      id: 'PAYPAL_EXTRA_200202',
      targetType: 'invoice',
      targetRef: inv.id,
      session: 'd4u_pi_extra_200202',
      amount: 30000n,
      currency: 'usd',
    })
    assert.equal(extraStatus, 'unallocated_extra_capture')
    const afterExtra = await findD4uInvoiceById(mainPool, inv.id)
    assert.equal(afterExtra?.captured_cents, 30000, 'd4u_invoice captured_cents must never double-accumulate')
  })

  // 6. Klarna/Afterpay 80000: auth_status=2 Pending kept alive vs auth_status=1 Void unlocks retry + installmentFacts hits d4u_invoice
  await t.test('6. Klarna 80000 auth_status=2 stays awaiting_clearing, auth_status=1 voids & installmentFacts hits d4u_invoice', async () => {
    // Verify P0-01 finality semantics directly (locked invariant)
    assert.equal(oceanFinality('query', { payment_results: '1', auth_status: '2', payment_details: '80000: Pending' }), 'pending')
    assert.equal(oceanFinality('query', { payment_results: '1', auth_status: '1', payment_details: 'Voided' }), 'declined')

    const inv = await seedD4uInvoice(mainPool, {
      displayId: 200203,
      amountCents: 42000,
      origin: 'manual',
      createdBy: 'staff_alice',
      title: 'Klarna Ring',
    })
    const tok = invoiceUnifiedToken({ display_id: inv.displayId, token: inv.token })
    let inspectResult: Observation = { kind: 'pending', trade: 'KL_TRADE_200203' }
    const fakePsp: Psp = {
      async channels() { return ['klarna', 'paypal'] },
      async config() { return { version: 1 } },
      async start() {
        return {
          session: { id: 'KL_TRADE_200203', provider: 'klarna' } as any,
          action: { type: 'redirect_url', url: 'https://klarna.example/pay', provider_order_id: 'KL_TRADE_200203' } as any,
        }
      },
      async inspect() { return inspectResult },
    }
    const core = new UnifiedPaymentCore({
      pool: mainPool,
      secret: TEST_SECRET,
      gateway: fakePsp,
      adapter: () => new InvoiceAdapter(zeroMedusaScope, mainPool),
      publish: async () => {},
    })
    const q = await core.resolve({ version: 1, target: { kind: 'invoice', token: tok } })
    const created = await core.create(
      {
        version: 1,
        target: { kind: 'invoice', token: tok },
        channel: 'klarna',
        platform: 'web',
        amount_cents: 42000,
        currency_code: 'usd',
        target_revision: q.target_revision,
        contact: sampleContact,
      },
      'idem-step3a-200203-01',
    )
    const approved = await core.confirm({ version: 1, intent_id: created.ref, return_token: created.return_token!, platform: 'web' })
    assert.equal(approved.status, 'awaiting_clearing')
    assert.equal(approved.clearing_kind, 'ocean_80000')

    // InvoiceAdapter.resolve must map ocean_80000 to 'approved' (NOT 'on_hold')
    const qApproved = await core.resolve({ version: 1, target: { kind: 'invoice', token: tok } })
    assert.equal(qApproved.invoice?.status, 'approved')

    // Recovery sweep while auth_status='2' (Pending) -> MUST stay awaiting_clearing!
    await mainPool.query(`UPDATE d4u_payment_intent SET next_recovery_at = now() - interval '1 minute' WHERE id = $1`, [created.ref])
    await core.sweep(false)
    const stillClearing = await mainPool.query(`SELECT status, clearing_kind FROM d4u_payment_intent WHERE id = $1`, [created.ref])
    assert.equal(stillClearing.rows[0].status, 'awaiting_clearing')

    // Recovery sweep when auth_status='1' (Void -> declined) -> MUST transition to failed & unlock!
    inspectResult = { kind: 'declined' }
    await mainPool.query(`UPDATE d4u_payment_intent SET next_recovery_at = now() - interval '1 minute' WHERE id = $1`, [created.ref])
    await core.sweep(false)
    const afterVoid = await mainPool.query(`SELECT status, failure_code, intent_no FROM d4u_payment_intent WHERE id = $1`, [created.ref])
    assert.equal(afterVoid.rows[0].status, 'failed')
    assert.equal(afterVoid.rows[0].failure_code, 'PAYMENT_FAILED')

    // P0-09: installmentFacts MUST match this d4u_invoice with access_token & retry_candidate=true!
    const facts = await installmentFacts(mainPool, TEST_ENV, '2025-01-01T00:00:00Z', afterVoid.rows[0].intent_no, true)
    assert.equal(facts.length, 1)
    assert.equal(facts[0].target_id, inv.id)
    assert.equal(facts[0].token, inv.token)
    assert.equal(facts[0].retry_candidate, true)

    // Unlocked: customer can now resolve invoice as retryable ('failed')
    const qUnlocked = await core.resolve({ version: 1, target: { kind: 'invoice', token: tok } })
    assert.equal(qUnlocked.invoice?.status, 'failed')
    assert.ok(qUnlocked.channels.length > 0)
  })

  // 7. PayPal eCheck (paypal_pending): on_hold distinction & enqueueInvoiceHolds (P1-03)
  await t.test('7. PayPal eCheck (paypal_pending) maps to on_hold (echeck) and triggers enqueueInvoiceHolds', async () => {
    const inv = await seedD4uInvoice(mainPool, {
      displayId: 200204,
      amountCents: 18000,
      origin: 'manual',
      createdBy: 'staff_alice',
      title: 'eCheck Ring',
    })
    const tok = invoiceUnifiedToken({ display_id: inv.displayId, token: inv.token })
    const fakePsp: Psp = {
      async channels() { return ['paypal'] },
      async config() { return { version: 1 } },
      async start() {
        return {
          session: { id: 'PP_ECHECK_200204', provider: 'paypal_ppcp' } as any,
          action: { type: 'redirect_url', url: 'https://paypal.example/echeck', provider_order_id: 'PP_ECHECK_200204' } as any,
        }
      },
      async inspect(_i, opts) {
        if (opts.beforeCapture) await opts.beforeCapture()
        return { kind: 'pending', trade: 'PP_CAP_PENDING_200204' }
      },
    }
    const core = new UnifiedPaymentCore({
      pool: mainPool,
      secret: TEST_SECRET,
      gateway: fakePsp,
      adapter: () => new InvoiceAdapter(zeroMedusaScope, mainPool),
      publish: async () => {},
    })
    const q = await core.resolve({ version: 1, target: { kind: 'invoice', token: tok } })
    const created = await core.create(
      {
        version: 1,
        target: { kind: 'invoice', token: tok },
        channel: 'paypal',
        platform: 'web',
        amount_cents: 18000,
        currency_code: 'usd',
        target_revision: q.target_revision,
        contact: sampleContact,
      },
      'idem-step3a-200204-01',
    )
    const held = await core.confirm({ version: 1, intent_id: created.ref, return_token: created.return_token!, platform: 'web' })
    assert.equal(held.status, 'awaiting_clearing')
    assert.equal(held.clearing_kind, 'paypal_pending')

    // Distinct from ocean_80000: must be 'on_hold' with payment_reason='echeck'
    const qHeld = await core.resolve({ version: 1, target: { kind: 'invoice', token: tok } })
    assert.equal(qHeld.invoice?.status, 'on_hold')
    const heldInv = await findD4uInvoiceById(mainPool, inv.id)
    const heldState = await d4uInvoicePaymentState(mainPool, heldInv!, true)
    assert.equal(heldState.status, 'on_hold')
    assert.equal(heldState.payment_reason, 'echeck')

    // enqueueInvoiceHolds must create on_hold_email for this d4u_invoice
    const { rows: [intentRow] } = await mainPool.query(`SELECT intent_no FROM d4u_payment_intent WHERE id = $1`, [created.ref])
    await enqueueInvoiceHolds(mainPool, intentRow.intent_no)
    const { rows: holdNotif } = await mainPool.query(
      `SELECT payload FROM d4u_content_record WHERE key = $1 AND deleted_at IS NULL`,
      [`paid-notification:${TEST_ENV}:${inv.id}:on_hold_email`],
    )
    assert.equal(holdNotif.length, 1)
    assert.equal(holdNotif[0].payload.order_no, '200204')
    assert.equal(await holdStillActive(mainPool, holdNotif[0].payload), true)
  })

  // 8. publish() crash fault injection -> worker 69 reconcilePaidNotificationsWorker + reconcilePaidOrders compensation
  await t.test('8. publish() crash recovery via reconcilePaidOrders & reconcilePaidNotificationsWorker (P0-05/P0-06)', async () => {
    const inv = await seedD4uInvoice(mainPool, {
      displayId: 200205,
      amountCents: 1999,
      origin: 'crm',
      createdBy: 'api:woocommerce-compat',
      crmRef: 'CRM-777',
      targetOrderId: 'ORD_STEP3A_1',
      ownerCustomerId: 'cus_alice',
      title: 'Crash Recovery Piece',
      metadata: { woo_compat: true, is_crm_order: 1, _crm: 'CRM-777' },
    })
    const tok = invoiceUnifiedToken({ display_id: inv.displayId, token: inv.token })
    const fakePsp: Psp = {
      async channels() { return ['paypal'] },
      async config() { return { version: 1 } },
      async start() {
        return {
          session: { id: 'PP_ORD_200205', provider: 'paypal_ppcp' } as any,
          action: { type: 'redirect_url', url: 'https://paypal.example/crash', provider_order_id: 'PP_ORD_200205' } as any,
        }
      },
      async inspect(_i, opts) {
        if (opts.beforeCapture) await opts.beforeCapture()
        return {
          kind: 'captured',
          capture: {
            provider_payment_id: 'PP_CAP_200205',
            captured_amount_cents: 1999,
            currency_code: 'usd',
            payment_method: 'paypal',
            captured_at: '2027-01-01T10:10:00.000Z',
          },
        }
      },
    }
    // Inject crash in publish()!
    const core = new UnifiedPaymentCore({
      pool: mainPool,
      secret: TEST_SECRET,
      gateway: fakePsp,
      adapter: () => new InvoiceAdapter(zeroMedusaScope, mainPool),
      publish: async () => { throw new Error('SIMULATED_CRASH_BEFORE_PUBLISH') },
    })
    const q = await core.resolve({ version: 1, target: { kind: 'invoice', token: tok } })
    const created = await core.create(
      {
        version: 1,
        target: { kind: 'invoice', token: tok },
        channel: 'paypal',
        platform: 'web',
        amount_cents: 1999,
        currency_code: 'usd',
        target_revision: q.target_revision,
        contact: sampleContact,
      },
      'idem-step3a-200205-01',
    )
    const settled = await core.confirm({ version: 1, intent_id: created.ref, return_token: created.return_token!, platform: 'web' })
    assert.equal(settled.status, 'settled')

    // Simulate missing payment link to prove reconcilePaidOrders restores it too
    await mainPool.query(`DELETE FROM d4u_order_payment_link WHERE source_ref = $1`, [inv.id])
    const recOrders = await reconcilePaidOrders(true, undefined, mainPool)
    assert.ok(recOrders.scanned >= 1)
    assert.equal(recOrders.review, 0)
    // Link restored & assertPaymentCurrent passes (55000 + 1999 = 56999)!
    await assertPaymentCurrent(mainPool, 'ORD_STEP3A_1', '56999')

    // Run worker 69 paid notifications reconciler (no Medusa scope!)
    // Use graphile_worker mode so reconcilePaidNotificationsWorker enqueues envelopes without trying real SMTP/RabbitMQ
    process.env.PAID_NOTIFICATIONS_DELIVERY_ENGINE = 'graphile_worker'
    await mainPool.query(`CREATE SCHEMA IF NOT EXISTS graphile_worker`)
    await mainPool.query(`CREATE TABLE IF NOT EXISTS graphile_worker._private_jobs (id bigserial PRIMARY KEY, task_identifier text, payload jsonb)`)
    await mainPool.query(`CREATE TABLE IF NOT EXISTS graphile_worker.jobs (id bigserial PRIMARY KEY, key text, locked_at timestamptz, attempts integer NOT NULL DEFAULT 0, max_attempts integer NOT NULL DEFAULT 3)`)
    await mainPool.query(`
      CREATE OR REPLACE FUNCTION graphile_worker.add_job(
        identifier text, payload json DEFAULT NULL, queue_name text DEFAULT NULL,
        run_at timestamptz DEFAULT NULL, max_attempts int DEFAULT NULL, job_key text DEFAULT NULL,
        priority int DEFAULT NULL, flags text[] DEFAULT NULL, job_key_mode text DEFAULT NULL
      ) RETURNS graphile_worker.jobs LANGUAGE sql AS $$
        INSERT INTO graphile_worker.jobs (key, max_attempts)
        VALUES (job_key, coalesce(max_attempts, 3))
        RETURNING *;
      $$;
    `)
    await reconcilePaidNotificationsWorker(mainPool, { warn() {} })
    process.env.PAID_NOTIFICATIONS_DELIVERY_ENGINE = 'direct'

    const notifRows = await mainPool.query(
      `SELECT key, payload FROM d4u_content_record
        WHERE key LIKE $1 AND deleted_at IS NULL ORDER BY key`,
      [`paid-notification:${TEST_ENV}:${inv.id}:%`],
    )
    const keys = notifRows.rows.map(r => r.key.split(':').pop())
    assert.deepEqual(keys.sort(), ['customer_email', 'email', 'queue'])

    const queuePayload = notifRows.rows.find(r => r.key.endsWith(':queue'))!.payload.payload
    assert.equal(queuePayload.order_no, '200205')
    assert.equal(queuePayload.amount, 19.99)
    assert.equal(queuePayload.crm_payment_evidence.schema, 'woo-order-paid-proof-v1')
    assert.equal(queuePayload.crm_payment_evidence.row.order_id, '200205')
    assert.equal(queuePayload.crm_payment_evidence.row.status, 'wc-processing')
    assert.equal(queuePayload.crm_payment_evidence.row.total_amount, '19.99')

    const custPayload = notifRows.rows.find(r => r.key.endsWith(':customer_email'))!.payload
    assert.equal(custPayload.recipient, 'payer@example.com')
    assert.ok(Array.isArray(custPayload.email_body?.attachments) && custPayload.email_body.attachments.length === 1)

    // Worker tracking reader also reads d4u_invoice cleanly
    const trackInv = await workerReaders(mainPool as any).invoice(inv.id)
    assert.equal(trackInv.display_id, 200205)
    const trackOrd = await workerReaders(mainPool as any).order(inv.id, false)
    assert.equal(trackOrd?.email, 'payer@example.com')
  })

  // 9. P0 Contracts: CRM get_order_status, Woo Mobile detail/list/notes/search/analytics, payment-bills, d4u pay CLI, anomalies 0 false positives, customer account & live chat
  await t.test('9. P0 contracts (Woo/CRM, analytics completed_at, payment-bills, d4u pay CLI, anomalies 0 false positives, account pending & live-chat)', async () => {
    // Mark invoice #200201 as completed for completed_at analytics verification
    await mainPool.query(`UPDATE public.d4u_invoice SET completed_at = '2027-01-01T10:30:00Z' WHERE display_id = 200201`)

    // CRM get_order_status & WooRepository.detail (ZERO query.graph calls for d4u_invoice!)
    const wooRepo = new WooRepository(zeroMedusaScope, mainPool)
    const statuses = await wooRepo.status(['200101', '200201', '200205', '999999'])
    assert.equal(statuses['200101'].exists, true)
    assert.equal(statuses['200101'].status, 'pending')
    assert.equal(statuses['200201'].exists, true)
    assert.equal(statuses['200201'].status, 'completed')
    assert.equal(statuses['200205'].exists, true)
    assert.equal(statuses['200205'].status, 'processing')
    assert.equal(statuses['200205'].source_type, 'CRM')
    assert.equal(statuses['999999'].exists, false)

    const { order: wooDetail } = await wooRepo.detail('200205')
    assert.equal(wooDetail.id, 200205)
    assert.equal(wooDetail.number, '200205')
    assert.equal(wooDetail.total, '19.99')
    assert.equal(wooDetail.transaction_id, 'PP_CAP_200205')
    assert.ok(wooDetail.payment_url.startsWith(`${TEST_ORIGIN}/payit/200205/wc_order_`))
    assert.ok(wooDetail.date_paid_gmt)

    // Woo Mobile search finds d4u_invoice by transaction ID & item title
    const searchRes = await wooRepo.list(
      { status: 'any', after: null, before: null, page: 1, per_page: 20, order: 'desc', orderby: 'date' },
      undefined,
      { term: 'PP_CAP_200205', predicate: orderSearchPredicate },
    )
    assert.equal(searchRes.total, 1)
    assert.equal(searchRes.orders[0].number, '200205')

    // Woo Mobile notes reads d4u_invoice
    const notes = await readOrderNotes(mainPool, '200205')
    assert.ok(notes.some(n => n.note.includes('Medusa 已登记收款')))

    // Woo Mobile analytics with date_type='date_completed' reads d4u_invoice completed_at / paid_at
    const stats = await wooMobileStats(
      { after: '2027-01-01T00:00:00', before: '2027-01-01T23:59:59', interval: 'day', date_type: 'date_completed', currency: 'USD' },
      undefined,
      'UTC',
      new Date('2027-01-01T12:00:00Z'),
    )
    assert.ok(stats.totals.orders_count >= 2, `Expected >=2 d4u_invoice orders in stats, got ${JSON.stringify(stats.totals)}`)
    assert.ok(stats.totals.total_sales >= 569.99)

    // payment-bills list & detail
    const superGrant = { enabled: true, super_admin: true, pages: ['invoices', 'orders', 'custom-orders'], create_invoices: true, manage_payment_limit: true }
    const billList = await listPaymentBills({ sources: ['medusa_invoice'], grant: superGrant as any }, { q: '200205' })
    assert.equal(billList.total, 1)
    assert.equal(billList.items[0].source, 'medusa_invoice')
    assert.equal(billList.items[0].display_number, '200205')
    assert.equal(billList.items[0].gross_cents, 1999)
    assert.equal(billList.items[0].payment_status, 'paid')

    const billDet = await paymentBillDetail({ sources: ['medusa_invoice'], grant: superGrant as any }, { source: 'medusa_invoice', ref: '200205' })
    assert.equal(billDet.display_number, '200205')
    assert.equal(billDet.payments.length, 1)
    assert.equal(billDet.payments[0].transaction_id, 'PP_CAP_200205')
    assert.ok(billDet.audit_history.some(e => e.operation === 'PAYMENT_CAPTURED'))

    // d4u pay CLI (list & get) returns manual unallocated d4u_invoice owned by staff_alice
    const cliInv = await seedD4uInvoice(mainPool, {
      displayId: 200206,
      amountCents: 12000,
      origin: 'manual',
      createdBy: 'staff_alice',
      targetOrderId: null,
      title: 'CLI Manual Ring',
    })
    const cliList = await listCliPayInvoices('staff_alice', { limit: 20, offset: 0 }, mainPool)
    assert.ok(cliList.rows.some(r => r.bill_no === 'INV-200206' && r.gross_cents === 12000))
    assert.ok(cliList.rows.some(r => r.bill_no === 'INV-200101'), 'CLI must keep reading historical legacy manual invoices too')
    const cliRow = await getCliPayInvoiceRow('staff_alice', '200206', mainPool)
    assert.equal(cliRow?.medusa_id, cliInv.id)

    // Financial reconciliation anomalies: ZERO allocated_invoice_unsettled false positives for settled d4u_invoice! (P1-01)
    let anomBody: any
    await getAnomalies(
      {
        auth_context: { actor_type: 'user', actor_id: 'admin_1' },
        staff_grant: superGrant,
        query: { limit: '50', offset: '0' },
      } as any,
      {
        setHeader() {},
        status() { return this },
        json(b: any) { anomBody = b; return this },
      } as any,
    )
    const falsePositives = anomBody.anomalies.filter((a: any) => a.status === 'allocated_invoice_unsettled')
    assert.equal(falsePositives.length, 0, `Unexpected allocated_invoice_unsettled false positives: ${JSON.stringify(falsePositives)}`)

    // P0-4 negative check: if d4u_payment_intent.status='settled' + allocated evidence exists BUT d4u_invoice
    // is still unpaid/captured_cents=0, anomalies MUST detect it as allocated_invoice_unsettled (0 silent omission)!
    const driftInv = await seedD4uInvoice(mainPool, {
      displayId: 200210,
      amountCents: 18000,
      origin: 'manual',
      createdBy: 'staff_alice',
      title: 'Drift Check Invoice',
    })
    await mainPool.query(
      `INSERT INTO d4u_payment_intent (
         id, business_env, intent_no, target_type, target_id, target_display_ref, target_revision,
         resource_keys, plan_json, payer_email, channel, provider_id, status, amount_cents, currency_code,
         idempotency_key, request_fingerprint, return_token_hash, return_until, capability_hash, expires_at,
         provider_payment_id, captured_at, settled_at
       ) VALUES (
         'upi_drift_200210', $1, 'd4u_pi_drift_200210', 'invoice', $2, '200210', $3,
         ARRAY['invoice:' || $2], '{}'::jsonb, 'drift@example.com', 'paypal', 'pp_paypal_paypal',
         'settled', 18000, 'usd', 'idem_drift_200210', $3, $3, now() + interval '1 hour', $3, now() + interval '1 hour',
         'PP_DRIFT_200210', now(), now()
       )`,
      [TEST_ENV, driftInv.id, 'a'.repeat(64)],
    )
    await recordEvidence(mainPool, {
      family: 'paypal',
      id: 'PP_DRIFT_200210',
      targetType: 'invoice',
      targetRef: driftInv.id,
      session: 'd4u_pi_drift_200210',
      amount: 18000n,
      currency: 'usd',
    })
    let driftAnomBody: any
    await getAnomalies(
      {
        auth_context: { actor_type: 'user', actor_id: 'admin_1' },
        staff_grant: superGrant,
        query: { limit: '50', offset: '0' },
      } as any,
      {
        setHeader() {},
        status() { return this },
        json(b: any) { driftAnomBody = b; return this },
      } as any,
    )
    assert.ok(
      driftAnomBody.anomalies.some((a: any) => a.status === 'allocated_invoice_unsettled' && a.target_ref === driftInv.id),
      'P0-4: unsettled d4u_invoice with settled intent + allocated evidence MUST be flagged as allocated_invoice_unsettled',
    )
    // Clean up synthetic drift rows
    await mainPool.query(`DELETE FROM d4u_payment_gateway_evidence WHERE psp_transaction_id = 'PP_DRIFT_200210'`)
    await mainPool.query(`DELETE FROM d4u_payment_intent WHERE id = 'upi_drift_200210'`)
    await mainPool.query(`UPDATE public.d4u_invoice SET deleted_at = now() WHERE id = $1`, [driftInv.id])

    // Customer account pending() includes unpaid targeted d4u_invoice (P1-06)
    await seedD4uInvoice(mainPool, {
      displayId: 200207,
      amountCents: 10000,
      origin: 'manual',
      createdBy: 'staff_alice',
      targetOrderId: 'ORD_STEP3A_1',
      ownerCustomerId: 'cus_alice',
      title: 'Pending Shipping Balance',
    })
    const storeOrderDetail = await accountDatabase(mainPool).run(work =>
      readStoreOrders(work, 'cus_alice', 'alice@example.com', { preview: false }, { id: 'ORD_STEP3A_1', query: {} }),
    ) as any
    assert.ok(
      storeOrderDetail.order.pending_payments.some((p: any) => p.amount_cents === '10000'),
      'store-orders pending() must surface unpaid targeted d4u_invoice',
    )

    // Live chat eligibility includes customer with only a d4u_invoice (P1-06)
    await seedD4uInvoice(mainPool, {
      displayId: 200208,
      amountCents: 5000,
      origin: 'manual',
      createdBy: 'staff_alice',
      recipientEmail: 'chatonly@example.com',
      title: 'Chat Eligibility Invoice',
    })
    const eligible = await isCustomerLiveChatEligible(mainPool, 'cus_chat_only', 'chatonly@example.com')
    assert.equal(eligible, true)
    const notEligible = await isCustomerLiveChatEligible(mainPool, 'cus_nobody', 'nobody@example.com')
    assert.equal(notEligible, false)
  })

  // 10. Standalone d4u_invoice_refund manual refund bookkeeping & denyAutomaticRefund guard (P1-02)
  await t.test('10. Standalone d4u_invoice_refund manual refund bookkeeping & denyAutomaticRefund enforcement', async () => {
    // Verify automatic PSP refund remains strictly blocked
    assert.throws(() => denyAutomaticRefund(), /AUTOMATIC_REFUND_DISABLED|disabled/i)

    const inv = await findD4uInvoiceById(mainPool, (await invoiceRecord('200202')).order_id)
    assert.ok(inv && inv.status === 'paid' && inv.captured_cents === 30000)

    // Partial manual refund ($100) + idempotent replay
    const r1 = await accountDatabase(mainPool).run(w => w.transaction(tx =>
      recordD4uInvoiceManualRefundPg(tx, {
        invoiceId: inv.id,
        idempotencyKey: 'manref-200202-1',
        amountCents: 10000,
        refundChannel: 'offline_paypal',
        reason: 'Partial goodwill refund',
        externalRefundRef: 'REF-EXT-1',
        recordedBy: 'finance_bob',
      }),
    ))
    assert.equal(r1.replayed, false)
    assert.equal(r1.invoice.refunded_cents, 10000)
    assert.equal(r1.invoice.status, 'paid')

    const r1Replay = await accountDatabase(mainPool).run(w => w.transaction(tx =>
      recordD4uInvoiceManualRefundPg(tx, {
        invoiceId: inv.id,
        idempotencyKey: 'manref-200202-1',
        amountCents: 10000,
        refundChannel: 'offline_paypal',
        reason: 'Partial goodwill refund',
        externalRefundRef: 'REF-EXT-1',
        recordedBy: 'finance_bob',
      }),
    ))
    assert.equal(r1Replay.replayed, true)
    assert.equal(r1Replay.refund.id, r1.refund.id)

    // Remaining $200 refund transitions status to 'refunded'
    const r2 = await accountDatabase(mainPool).run(w => w.transaction(tx =>
      recordD4uInvoiceManualRefundPg(tx, {
        invoiceId: inv.id,
        idempotencyKey: 'manref-200202-2',
        amountCents: 20000,
        refundChannel: 'offline_paypal',
        reason: 'Final refund',
        externalRefundRef: 'REF-EXT-2',
        recordedBy: 'finance_bob',
      }),
    ))
    assert.equal(r2.invoice.refunded_cents, 30000)
    assert.equal(r2.invoice.status, 'refunded')

    // Exceeding captured amount must fail
    await assert.rejects(() => accountDatabase(mainPool).run(w => w.transaction(tx =>
      recordD4uInvoiceManualRefundPg(tx, {
        invoiceId: inv.id,
        idempotencyKey: 'manref-200202-3',
        amountCents: 1,
        refundChannel: 'offline_paypal',
        recordedBy: 'finance_bob',
      }),
    )), /exceeds/i)

    // Hardening: order-linked d4u_invoice (#200205 -> ORD_STEP3A_1) MUST be rejected by standalone manual refund
    const linkedInv = await invoiceRecord('200205')
    await assert.rejects(() => accountDatabase(mainPool).run(w => w.transaction(tx =>
      recordD4uInvoiceManualRefundPg(tx, {
        invoiceId: linkedInv.order_id,
        idempotencyKey: 'manref-linked-200205',
        amountCents: 100,
        refundChannel: 'offline_paypal',
        recordedBy: 'finance_bob',
      }),
    )), /linked to an order|allocated to an order/i)

    // paymentBillDetail reflects standalone manual refunds
    const superGrant = { enabled: true, super_admin: true, pages: ['invoices', 'orders', 'custom-orders'], create_invoices: true, manage_payment_limit: true }
    const det = await paymentBillDetail({ sources: ['medusa_invoice'], grant: superGrant as any }, { source: 'medusa_invoice', ref: '200202' })
    assert.equal(det.payment_status, 'refunded')
    assert.equal(det.refunded_cents, 30000)
    assert.equal(det.refunds.filter(r => r.status === 'manual').length, 2)
  })

  // 11. Pure PG updateInvoiceContact optimistic lock + voidInvoice CAS (0 Medusa workflows)
  await t.test('11. Pure PG updateInvoiceContact optimistic lock & voidInvoice atomic CAS on d4u_invoice', async () => {
    const rec = await invoiceRecord('200206')
    assert.equal(rec.contact_version, 0)

    const updated = await updateInvoiceContact(zeroMedusaScope, rec, {
      email: 'updated-cli@example.com',
      note: 'Updated note',
      contact_version: 0,
    }, 'staff_alice')
    assert.equal(updated.invoice.contact_version, 1)
    assert.equal(updated.invoice.invoice_email, 'updated-cli@example.com')

    // Stale contact_version rejected
    await assert.rejects(() => updateInvoiceContact(zeroMedusaScope, rec, {
      email: 'stale@example.com',
      note: 'Stale',
      contact_version: 0,
    }, 'staff_alice'), /changed in another page/i)

    // Void unpaid d4u_invoice with 0 cancelOrderWorkflow calls
    const voided = await invoiceAction(zeroMedusaScope, '200206', 'staff_alice', 'void')
    assert.equal(voided.invoice.status, 'canceled')

    // Refuses voiding a paid d4u_invoice
    await assert.rejects(() => invoiceAction(zeroMedusaScope, '200205', 'staff_alice', 'void'))
  })

  // 12. P0-3: Editing recipient_email on d4u_invoice during awaiting_customer freezes owner_email so capture settles cleanly
  await t.test('12. P0-3: in-flight updateInvoiceContact email edit freezes metadata_json.owner_email and never triggers manual_review_required', async () => {
    // CRM/Woo Mobile invoice starts with empty recipient_email ('')
    const inv = await seedD4uInvoice(mainPool, {
      displayId: 200209,
      amountCents: 24500,
      origin: 'crm',
      createdBy: 'api:crm',
      recipientEmail: '',
      title: 'CRM Mid-Checkout Email Edit Ring',
    })
    const tok = invoiceUnifiedToken({ display_id: inv.displayId, token: inv.token })
    const fakePsp: Psp = {
      async channels() { return ['ocean_card'] },
      async config() { return { version: 1 } },
      async start(i) {
        return {
          session: { id: 'OC_SESS_200209', provider: 'ocean_card' } as any,
          action: { type: 'redirect_url', url: 'https://ocean.example/pay/200209', provider_order_id: 'OC_SESS_200209' } as any,
        }
      },
      async inspect() {
        // Gateway webhook/poll after real PSP debit: capture already occurred on PSP
        return {
          kind: 'captured',
          capture: {
            provider_payment_id: 'OC_CAP_200209',
            captured_amount_cents: 24500,
            currency_code: 'usd',
            payment_method: 'Credit Card',
            captured_at: '2027-01-01T10:35:00.000Z',
          },
        }
      },
    }
    const core = new UnifiedPaymentCore({
      pool: mainPool,
      secret: TEST_SECRET,
      gateway: fakePsp,
      adapter: () => new InvoiceAdapter(zeroMedusaScope, mainPool),
      publish: async () => {},
    })
    const q = await core.resolve({ version: 1, target: { kind: 'invoice', token: tok } })
    const created = await core.create(
      {
        version: 1,
        target: { kind: 'invoice', token: tok },
        channel: 'ocean_card',
        platform: 'web',
        amount_cents: 24500,
        currency_code: 'usd',
        target_revision: q.target_revision,
        contact: sampleContact,
      },
      'idem-step3a-200209-01',
    )
    assert.equal(created.status, 'awaiting_customer')

    // Staff adds a recipient email while customer is completing 3DS on gateway
    const liveRec = await invoiceRecord('200209')
    const edited = await updateInvoiceContact(zeroMedusaScope, liveRec, {
      email: 'late-added@example.com',
      note: 'Added customer email mid-checkout',
      contact_version: 0,
    }, 'staff_alice')
    assert.equal(edited.invoice.invoice_email, 'late-added@example.com')

    const frozenRow = await findD4uInvoiceById(mainPool, inv.id)
    assert.equal(frozenRow?.email, 'late-added@example.com')
    assert.equal(frozenRow?.metadata_json?.owner_email, '', 'original empty owner_email must be frozen in metadata_json')

    // Gateway capture webhook arrives: MUST settle cleanly (0 manual_review_required, 0 TARGET_AMOUNT_CHANGED)!
    const { rows: [intentRow] } = await mainPool.query(
      `SELECT intent_no, gateway_order_no FROM d4u_payment_intent WHERE id = $1`,
      [created.ref],
    )
    const settled = await core.handleOceanWebhook({
      provider: 'ocean_card',
      body: {
        order_number: intentRow.gateway_order_no ?? intentRow.intent_no,
        payment_id: 'OC_CAP_200209',
        payment_status: '1',
      },
    } as any)
    assert.equal(settled.status, 'settled')

    const paidInv = await findD4uInvoiceById(mainPool, inv.id)
    assert.equal(paidInv?.status, 'paid')
    assert.equal(paidInv?.captured_cents, 24500)
    assert.equal(paidInv?.email, 'late-added@example.com')
    assert.equal(paidInv?.payer_email, 'payer@example.com')

    // receiptContact must NOT throw OWNER_CHANGED
    const orderSnap = await buildD4uInvoiceOrderSnapshot(mainPool, paidInv!)
    const rc = await receiptContact(mainPool, orderSnap)
    assert.equal(rc?.order?.email, 'payer@example.com')
  })
})
