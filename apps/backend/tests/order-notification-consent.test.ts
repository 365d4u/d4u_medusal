import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import {
  assertCardPaymentContact,
  buildOrderNotificationConsentRecord,
  ORDER_NOTIFICATION_CONSENT_COPY_VERSION,
} from '../src/shared/contracts'
import { eventSchemaV8 } from '../src/modules/customization/schema-events-v8'
import { Migration20261220150000 } from '../src/modules/sms-consent/migrations/Migration20261220150000'
import { Migration20261220210000 } from '../src/modules/sms-consent/migrations/Migration20261220210000'
import {
  cardContactFingerprint,
  freezePaymentContact,
  readCardPaymentContact,
} from '../src/modules/payment-shared/payment-contact'
import { recordCheckoutSmsConsentAudit } from '../src/modules/payment-shared/order-notification-consent'

async function setupDb(includeSmsTable = true) {
  const pg = new PGlite()
  await pg.exec(eventSchemaV8[0])
  if (includeSmsTable) {
    const m1 = new Migration20261220150000(null!, null!)
    await m1.up()
    for (const sql of m1.getQueries()) await pg.exec(String(sql))
    const m2 = new Migration20261220210000(null!, null!)
    await m2.up()
    for (const sql of m2.getQueries()) await pg.exec(String(sql))
  }
  const db = {
    query: async (sql: string, args?: unknown[]) => {
      const res = await pg.query(sql, args)
      return { rows: res.rows as any[], rowCount: res.rows.length }
    },
  }
  return { pg, db }
}

test('Item 894: order_notification_consent freezes into d4u_payment_contact without altering cardContactFingerprint, dual-writes & deduplicates d4u_sms_consent_submission, and fails open', async (t) => {
  const { pg, db } = await setupDb(true)
  t.after(() => pg.close())

  const shipping = {
    first_name: "O'Brien",
    last_name: 'Jean-Luc',
    address_1: '725 Fifth Avenue',
    address_2: '',
    city: 'New York',
    province: 'NY',
    postal_code: '10022',
    country_code: 'us',
    phone: '+1 (212) 555-0194',
  }
  const contact = assertCardPaymentContact(
    { contact_version: 1, email: 'buyer@example.test', shipping_address: shipping, order_notification_consent: true },
    'ocean_card'
  )!
  const fingerprint = cardContactFingerprint(
    'card_1',
    'ocean_card',
    'partial',
    ['co_1'],
    'usd',
    '/',
    contact
  )

  const consentTrue = buildOrderNotificationConsentRecord(true, {
    consentedAt: '2026-12-28T01:00:00.000Z',
    sourcePath: '/pay',
  })
  await freezePaymentContact(db, {
    session_id: 'd4u_pi_consent_true',
    collection_id: 'card/card_1',
    target_type: 'payment_card',
    target_id: 'card_1',
    provider_id: 'ocean_card',
    payment_version: 'v1/pi_1',
    customer_id: 'cust_1',
    owner_email: 'buyer@example.test',
    email: contact.email,
    shipping_address: contact.shipping_address,
    billing_address: contact.billing_address,
    same_address: true,
    order_notification_consent: consentTrue,
    amount: '150.00',
    currency_code: 'usd',
  })

  // Idempotent replay with a different consented_at timestamp must not trigger SESSION_CONTACT_CONFLICT
  await freezePaymentContact(db, {
    session_id: 'd4u_pi_consent_true',
    collection_id: 'card/card_1',
    target_type: 'payment_card',
    target_id: 'card_1',
    provider_id: 'ocean_card',
    payment_version: 'v1/pi_1',
    customer_id: 'cust_1',
    owner_email: 'buyer@example.test',
    email: contact.email,
    shipping_address: contact.shipping_address,
    billing_address: contact.billing_address,
    same_address: true,
    order_notification_consent: buildOrderNotificationConsentRecord(true, {
      consentedAt: '2026-12-28T01:05:00.000Z',
      sourcePath: '/pay',
    }),
    amount: '150.00',
    currency_code: 'usd',
  })

  // Historical fingerprint read remains 100% compatible with consent stored in contact_json
  const readBack = await readCardPaymentContact(db, {
    id: 'pi_1',
    intent_no: 'd4u_pi_consent_true',
    payment_card_id: 'card_1',
    customer_id: 'cust_1',
    customer_email: 'buyer@example.test',
    payment_provider: 'ocean_card',
    currency_code: 'usd',
    amount_cents: 15000,
    selected_order_ids_json: ['co_1'],
    payment_mode: 'partial',
    return_path: '/',
    request_fingerprint: fingerprint,
  })
  assert.deepEqual(readBack, contact)
  const storedJson = (
    await pg.query<{ contact_json: any }>(
      'SELECT contact_json FROM d4u_payment_contact WHERE session_id=$1',
      ['d4u_pi_consent_true']
    )
  ).rows[0].contact_json
  assert.equal(storedJson.order_notification_consent.granted, true)
  assert.equal(storedJson.order_notification_consent.copy_version, ORDER_NOTIFICATION_CONSENT_COPY_VERSION)
  assert.deepEqual(storedJson.order_notification_consent.channels, ['email', 'sms'])

  // Dual-write audit table succeeds once and deduplicates rapid retries
  const firstInsert = await recordCheckoutSmsConsentAudit(db, {
    first_name: shipping.first_name,
    last_name: shipping.last_name,
    email: 'buyer@example.test',
    phone: shipping.phone,
    source_url: '/pay',
    ip_address: '203.0.113.10',
    user_agent: 'Mozilla/5.0 Test',
  })
  assert.equal(firstInsert, true)
  const secondInsert = await recordCheckoutSmsConsentAudit(db, {
    first_name: shipping.first_name,
    last_name: shipping.last_name,
    email: 'BUYER@EXAMPLE.TEST',
    phone: '+12125550194',
    source_url: '/pay',
    ip_address: '203.0.113.10',
    user_agent: 'Mozilla/5.0 Test',
  })
  assert.equal(secondInsert, false)
  const auditRows = (await pg.query<any>('SELECT * FROM d4u_sms_consent_submission')).rows
  assert.equal(auditRows.length, 1)
  assert.equal(auditRows[0].sms_consent, true)
  assert.equal(auditRows[0].consent_copy_version, ORDER_NOTIFICATION_CONSENT_COPY_VERSION)
  assert.equal(auditRows[0].source_url, '/pay')
  assert.equal(auditRows[0].phone_normalized, '+12125550194')

  // Opt-out (false) freezes granted=false & consented_at=null and never writes audit rows
  await freezePaymentContact(db, {
    session_id: 'd4u_pi_consent_false',
    collection_id: 'intent/upi_2',
    target_type: 'cart',
    target_id: 'cart_1',
    provider_id: 'pp_paypal_paypal',
    payment_version: 'rev_1',
    customer_id: null,
    owner_email: 'optout@example.test',
    email: 'optout@example.test',
    shipping_address: shipping,
    billing_address: shipping,
    order_notification_consent: buildOrderNotificationConsentRecord(false, { sourcePath: '/checkout' }),
    amount: '150.00',
    currency_code: 'usd',
  })
  const optOutJson = (
    await pg.query<{ contact_json: any }>(
      'SELECT contact_json FROM d4u_payment_contact WHERE session_id=$1',
      ['d4u_pi_consent_false']
    )
  ).rows[0].contact_json
  assert.equal(optOutJson.order_notification_consent.granted, false)
  assert.equal(optOutJson.order_notification_consent.consented_at, null)
  assert.equal((await pg.query('SELECT * FROM d4u_sms_consent_submission')).rows.length, 1)

  // Missing audit table must fail open without blocking payment
  const { pg: pgNoTable, db: dbNoTable } = await setupDb(false)
  t.after(() => pgNoTable.close())
  const skipped = await recordCheckoutSmsConsentAudit(dbNoTable, {
    first_name: 'Ada',
    last_name: 'Test',
    email: 'ada@example.test',
    phone: '2125550194',
    source_url: '/checkout',
  })
  assert.equal(skipped, false)
})
