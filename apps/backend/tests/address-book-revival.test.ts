import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { accountFixture } from './account-fixture'
import { accountService } from '../src/modules/customer-account/account'
import { accountInput, AccountInputError } from '../src/shared/contracts'
import {
  backfillCustomerAddresses,
  extractValidatedBackfillAddress,
} from '../src/scripts/backfill-customer-addresses'
import type { Connection } from '../src/modules/customization/store'

test('medusaAccount deduplicates identical addresses and auto-defaults the first saved address', async () => {
  const pg = new PGlite()
  try {
    const f = await accountFixture(pg, 'secret-address-book-revival')
    const service = accountService(f.deps)
    const customerId = 'cus_account'

    // 1. First address saved WITHOUT explicit default flags -> automatically marked default shipping & billing
    const first = (
      await service.createAddress(
        customerId,
        accountInput.createAddress({
          first_name: 'Elena',
          last_name: 'Rossi',
          address_1: '725 Fifth Ave',
          city: 'New York',
          province: 'NY',
          postal_code: '10022',
          country_code: 'US',
          phone: '(310) 555-2345',
        })
      )
    ).address

    assert.equal(first.phone, '+13105552345')
    assert.equal(first.is_default_shipping, true)
    assert.equal(first.is_default_billing, true)

    // 2. Re-saving the exact same address with different casing/spacing/phone format reuses the existing row
    const duplicate = (
      await service.createAddress(
        customerId,
        accountInput.createAddress({
          first_name: '  elena ',
          last_name: 'ROSSI',
          address_1: '725   Fifth Ave',
          city: 'new york',
          province: 'ny',
          postal_code: '10022',
          country_code: 'US',
          phone: '+1 310 555 2345',
        })
      )
    ).address

    assert.equal(duplicate.id, first.id)
    assert.equal((await service.addresses(customerId)).addresses.length, 1)

    // 3. Second distinct address does NOT force-override defaults unless requested
    const second = (
      await service.createAddress(
        customerId,
        accountInput.createAddress({
          first_name: 'Elena',
          last_name: 'Rossi',
          address_1: '10 Downing Street',
          city: 'London',
          country_code: 'GB',
          phone: '07911 123456',
        })
      )
    ).address

    assert.notEqual(second.id, first.id)
    assert.equal(second.phone, '+447911123456')
    assert.equal(second.is_default_shipping, false)
    assert.equal(second.is_default_billing, false)
    assert.equal((await service.addresses(customerId)).addresses.length, 2)

    // 4. Re-submitting duplicate second address with is_default_shipping: true promotes it without inserting a 3rd row
    const promoted = (
      await service.createAddress(
        customerId,
        accountInput.createAddress({
          first_name: 'Elena',
          last_name: 'Rossi',
          address_1: '10 Downing Street',
          city: 'London',
          country_code: 'GB',
          phone: '+447911123456',
          is_default_shipping: true,
        })
      )
    ).address
    assert.equal(promoted.id, second.id)
    assert.equal(promoted.is_default_shipping, true)
    assert.equal((await service.addresses(customerId)).addresses.length, 2)
  } finally {
    await pg.close()
  }
})

test('legacy incomplete addresses remain readable and default-toggleable, while content edits enforce unified rules', async () => {
  const pg = new PGlite()
  try {
    const f = await accountFixture(pg, 'secret-address-legacy')
    const service = accountService(f.deps)
    const customerId = 'cus_account'

    // Seed a legacy address missing phone & postal_code directly in storage
    f.addresses.push({
      id: 'addr_legacy_1',
      customer_id: customerId,
      address_name: 'Old Home',
      first_name: null,
      last_name: null,
      company: null,
      address_1: '123 Legacy Way',
      address_2: null,
      city: 'Austin',
      province: 'TX',
      postal_code: null,
      country_code: 'us',
      phone: null,
      is_default_shipping: false,
      is_default_billing: false,
    })

    // GET list succeeds without throwing
    const list = (await service.addresses(customerId)).addresses
    assert.equal(list.length, 1)
    assert.equal(list[0].id, 'addr_legacy_1')
    assert.equal(list[0].phone, null)

    // Default-only toggle succeeds on legacy row
    const toggled = (
      await service.updateAddress(
        customerId,
        'addr_legacy_1',
        accountInput.updateAddress({ is_default_shipping: true })
      )
    ).address
    assert.equal(toggled.is_default_shipping, true)

    // Partial content edit that leaves legacy row incomplete is rejected
    await assert.rejects(
      () =>
        service.updateAddress(
          customerId,
          'addr_legacy_1',
          accountInput.updateAddress({ city: 'Dallas' })
        ),
      AccountInputError
    )

    // Full valid content edit upgrades and normalizes phone to E.164
    const upgraded = (
      await service.updateAddress(
        customerId,
        'addr_legacy_1',
        accountInput.updateAddress({
          first_name: 'Elena',
          last_name: 'Rossi',
          address_1: '123 Legacy Way',
          city: 'Dallas',
          province: 'TX',
          postal_code: '75201',
          country_code: 'US',
          phone: '(214) 555-2345',
        })
      )
    ).address
    assert.equal(upgraded.phone, '+12145552345')
    assert.equal(upgraded.postal_code, '75201')
  } finally {
    await pg.close()
  }
})

test('backfillCustomerAddresses defaults to read-only dry-run and safely filters dirty/unpaid/proxy rows on apply', async () => {
  const pg = new PGlite()
  try {
    await pg.exec(`
      CREATE TABLE public.customer (
        id text PRIMARY KEY,
        email text,
        has_account boolean NOT NULL DEFAULT false,
        deleted_at timestamptz NULL
      );
      CREATE TABLE public.customer_address (
        id text PRIMARY KEY,
        customer_id text NOT NULL,
        address_name text NULL,
        is_default_shipping boolean NOT NULL DEFAULT false,
        is_default_billing boolean NOT NULL DEFAULT false,
        company text NULL,
        first_name text NULL,
        last_name text NULL,
        address_1 text NULL,
        address_2 text NULL,
        city text NULL,
        country_code text NULL,
        province text NULL,
        postal_code text NULL,
        phone text NULL,
        metadata jsonb NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz NULL
      );
      CREATE TABLE public.payment (
        id text PRIMARY KEY,
        payment_collection_id text NOT NULL,
        payment_session_id text NULL,
        captured_at timestamptz NULL,
        deleted_at timestamptz NULL
      );
      CREATE TABLE public.order_payment_collection (
        order_id text NOT NULL,
        payment_collection_id text NOT NULL,
        deleted_at timestamptz NULL
      );
      CREATE TABLE public.order_address (
        id text PRIMARY KEY,
        first_name text NULL,
        last_name text NULL,
        company text NULL,
        address_1 text NULL,
        address_2 text NULL,
        city text NULL,
        province text NULL,
        postal_code text NULL,
        country_code text NULL,
        phone text NULL,
        deleted_at timestamptz NULL
      );
      CREATE TABLE public."order" (
        id text PRIMARY KEY,
        customer_id text NULL,
        shipping_address_id text NULL,
        status text NOT NULL DEFAULT 'pending',
        is_draft_order boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz NULL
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
    `)

    // Seed customers:
    // 1. cus_ok_contact: 0 addresses, paid cart contact with national US phone -> eligible, E.164 normalized
    // 2. cus_ok_order: 0 addresses, paid native order_address with UK local phone -> eligible, E.164 normalized
    // 3. cus_dirty_phone: 0 addresses, paid order with fictional 555-0194 phone -> skipped
    // 4. cus_missing_zip: 0 addresses, paid US order missing ZIP -> skipped
    // 5. cus_unpaid: 0 addresses, unpaid order only -> skipped_no_paid_order
    // 6. cus_proxy: 0 addresses, paid contact where payer email != customer email -> skipped_no_paid_order
    // 7. cus_existing: already has 1 address -> not scanned
    // 8. cus_guest: has_account = false -> not scanned
    await pg.exec(`
      INSERT INTO public.customer (id, email, has_account) VALUES
        ('cus_ok_contact', 'elena@example.com', true),
        ('cus_ok_order', 'claire@example.co.uk', true),
        ('cus_dirty_phone', 'dirty@example.com', true),
        ('cus_missing_zip', 'nozip@example.com', true),
        ('cus_unpaid', 'unpaid@example.com', true),
        ('cus_proxy', 'owner@example.com', true),
        ('cus_existing', 'existing@example.com', true),
        ('cus_guest', 'guest@example.com', false);

      INSERT INTO public.customer_address (id, customer_id, address_1, city, country_code, is_default_shipping, is_default_billing)
      VALUES ('cuaddr_existing', 'cus_existing', '1 Existing St', 'Boston', 'us', true, true);

      -- Captured payments
      INSERT INTO public.payment (id, payment_collection_id, payment_session_id, captured_at) VALUES
        ('pay_1', 'pc_1', 'sess_1', '2026-12-20T10:00:00Z'),
        ('pay_2', 'pc_2', 'sess_2', '2026-12-21T10:00:00Z'),
        ('pay_3', 'pc_3', 'sess_3', '2026-12-22T10:00:00Z'),
        ('pay_4', 'pc_4', 'sess_4', '2026-12-22T10:00:00Z'),
        ('pay_unpaid', 'pc_unpaid', 'sess_unpaid', NULL),
        ('pay_proxy', 'pc_proxy', 'sess_proxy', '2026-12-23T10:00:00Z');

      -- 1. Valid d4u_payment_contact (national US format -> normalized to +13105552345)
      INSERT INTO public.d4u_payment_contact (
        business_env, session_id, collection_id, target_type, target_id, provider_id, payment_version, contact_json
      ) VALUES (
        'production', 'sess_1', 'pc_1', 'cart', 'cart_1', 'pp_paypal_paypal', '1',
        '{"customer_id":"cus_ok_contact","owner_email":"elena@example.com","email":"elena@example.com","shipping_address":{"first_name":"Elena","last_name":"Rossi","address_1":"725 Fifth Ave","address_2":"Suite 1400","city":"New York","province":"NY","postal_code":"10022","country_code":"us","phone":"(310) 555-2345"}}'::jsonb
      ),
      -- 6. Proxy payer contact (payer email != owner email -> must NOT pollute owner)
      (
        'production', 'sess_proxy', 'pc_proxy', 'invoice', 'ord_proxy', 'pp_paypal_paypal', '1',
        '{"customer_id":"cus_proxy","owner_email":"owner@example.com","email":"friend@other.com","shipping_address":{"first_name":"Friend","last_name":"Payer","address_1":"99 Friend Ln","city":"Miami","province":"FL","postal_code":"33101","country_code":"US","phone":"+13055552345"}}'::jsonb
      );

      -- Native orders + order_address
      INSERT INTO public.order_address (id, first_name, last_name, address_1, city, province, postal_code, country_code, phone) VALUES
        ('oa_uk', 'Claire', 'Bennett', '10 Downing Street', 'London', NULL, 'SW1A 2AA', 'gb', '07911 123456'),
        ('oa_dirty_phone', 'Bad', 'Phone', '123 Main St', 'New York', 'NY', '10022', 'us', '+1 (212) 555-0194'),
        ('oa_missing_zip', 'No', 'Zip', '456 Oak Ave', 'Chicago', 'IL', '', 'us', '+13125552345'),
        ('oa_unpaid', 'Not', 'Paid', '789 Pine St', 'Seattle', 'WA', '98101', 'us', '+12065552345');

      INSERT INTO public."order" (id, customer_id, shipping_address_id, status, created_at) VALUES
        ('ord_uk', 'cus_ok_order', 'oa_uk', 'completed', '2026-12-21T10:00:00Z'),
        ('ord_dirty', 'cus_dirty_phone', 'oa_dirty_phone', 'completed', '2026-12-22T10:00:00Z'),
        ('ord_nozip', 'cus_missing_zip', 'oa_missing_zip', 'completed', '2026-12-22T10:00:00Z'),
        ('ord_unpaid', 'cus_unpaid', 'oa_unpaid', 'pending', '2026-12-22T10:00:00Z');

      INSERT INTO public.order_payment_collection (order_id, payment_collection_id) VALUES
        ('ord_uk', 'pc_2'),
        ('ord_dirty', 'pc_3'),
        ('ord_nozip', 'pc_4'),
        ('ord_unpaid', 'pc_unpaid');
    `)

    const db: Connection = { query: pg.query.bind(pg) as Connection['query'] }

    // 1. Default mode = dry-run (0 DB writes)
    const dry = await backfillCustomerAddresses(db, { businessEnv: 'production' })
    assert.equal(dry.mode, 'dry_run')
    assert.equal(dry.scanned_customers, 6)
    assert.equal(dry.eligible_customers, 2)
    assert.equal(dry.written_addresses, 0)
    assert.equal(dry.skipped_no_paid_order, 2) // cus_unpaid + cus_proxy
    assert.equal(dry.skipped_invalid_address, 2) // cus_dirty_phone + cus_missing_zip
    assert.equal(dry.skipped_reasons.missing_or_invalid_phone_e164, 1)
    assert.equal(dry.skipped_reasons.missing_or_invalid_region_or_postal, 1)
    assert.equal(dry.samples.length, 2)
    // Samples are redacted (no raw email / raw phone)
    assert.ok(dry.samples.every((s) => s.masked_email.includes('***') && s.masked_phone.includes('******')))
    const countAfterDry = await pg.query<{ count: string }>('SELECT count(*)::text AS count FROM public.customer_address')
    assert.equal(countAfterDry.rows[0].count, '1')

    // 2. Explicit --apply writes ONLY the 2 eligible addresses with E.164 & default flags
    const applied = await backfillCustomerAddresses(db, { apply: true, businessEnv: 'production' })
    assert.equal(applied.mode, 'apply')
    assert.equal(applied.written_addresses, 2)

    const inserted = await pg.query<{
      customer_id: string
      country_code: string
      phone: string
      is_default_shipping: boolean
      is_default_billing: boolean
    }>(
      `SELECT customer_id, country_code, phone, is_default_shipping, is_default_billing
       FROM public.customer_address
       WHERE customer_id IN ('cus_ok_contact', 'cus_ok_order')
       ORDER BY customer_id ASC`
    )
    assert.deepEqual(inserted.rows, [
      {
        customer_id: 'cus_ok_contact',
        country_code: 'us',
        phone: '+13105552345',
        is_default_shipping: true,
        is_default_billing: true,
      },
      {
        customer_id: 'cus_ok_order',
        country_code: 'gb',
        phone: '+447911123456',
        is_default_shipping: true,
        is_default_billing: true,
      },
    ])

    // 3. Idempotent on re-run: 0 eligible, 0 written
    const rerun = await backfillCustomerAddresses(db, { apply: true, businessEnv: 'production' })
    assert.equal(rerun.eligible_customers, 0)
    assert.equal(rerun.written_addresses, 0)

    // Pure extraction unit check for emoji / dirty city
    const dirtyEmoji = extractValidatedBackfillAddress({
      first_name: 'Elena',
      last_name: 'Rossi',
      address_1: '725 Fifth Ave 💍',
      city: 'New York',
      province: 'NY',
      postal_code: '10022',
      country_code: 'US',
      phone: '+13105552345',
    })
    assert.equal(dirtyEmoji.ok, false)
    if (!dirtyEmoji.ok) assert.equal(dirtyEmoji.reason, 'missing_or_invalid_street')
  } finally {
    await pg.close()
  }
})
