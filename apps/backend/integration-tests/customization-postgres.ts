import { disabledRefund } from '../tests/historical-refund-fixture'
// Run with "medusa exec ./integration-tests/customization-postgres.ts" on a migrated test database.
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { Modules } from '@medusajs/framework/utils'
import type { ExecArgs, IOrderModuleService, IProductModuleService } from '@medusajs/framework/types'
import { customizationRuntime } from '../src/adapters/medusa-customization-acl'
import { guardNativeOperation } from '../src/lib/native-order-boundary'
import { cancelCustomOrder, createCustomDraft } from '../src/workflows/customization/orders'
import { recordCustomPayment } from '../src/workflows/customization/payments'
import { createCombinedPaymentCard, settleCombinedPaymentCard } from '../src/workflows/customization/cards'
import { type Actor, type CustomizationRuntime } from '../src/modules/customization/store'
import { createPaymentIntent, capturePaymentIntent, getIntent } from '../src/workflows/customization/intents'
import { refundUnallocatedIntent, refundOrder } from '../src/workflows/customization/refunds'
import { dispatchPendingCustomOutboxEvents } from '../src/modules/customization/outbox'
import { protocolFixture } from '../tests/custom-gateway-fixture'
import { contentRecord } from '../src/lib/store-management'
import { enqueuePaidOrder, notificationKey } from '../src/lib/paid-notifications'
import { Migration20261209000000 } from '../src/modules/customization/migrations/Migration20261209000000'
import { Migration20261209000001 } from '../src/modules/customization/migrations/Migration20261209000001'
import { Migration20261209082011 } from '../src/modules/customization/migrations/Migration20261209082011'
import { Migration20261209093345 } from '../src/modules/customization/migrations/Migration20261209093345'
import { Migration20261210091500 } from '../src/modules/customization/migrations/Migration20261210091500'
import { Migration20261221120000 } from '../src/modules/customization/migrations/Migration20261221120000'
import { verifyCheckoutCatalog } from '../tests/checkout-catalog'
import { verifyConcurrentCapture, verifyInterruptedRecovery } from '../tests/custom-recovery-cases'

// Exercise all public migration methods in an isolated schema. Transactional
// rollback removes the fixture without changing the application's migration history.
async function roundTripMigrations(sql: Client, fixture: {orderId:string;refundId:string}) {
  await sql.query('BEGIN')
  try {
    const schema = 'roundtrip_' + randomUUID().replace(/-/g,'')
    await sql.query('CREATE SCHEMA ' + schema)
    await sql.query('SET LOCAL search_path TO ' + schema)
    const migrations = [Migration20261209000000, Migration20261209000001, Migration20261209082011, Migration20261209093345, Migration20261210091500]
    const run = async (direction: 'up' | 'down') => {
      for (const M of direction === 'up' ? migrations : [...migrations].reverse()) {
        // These migrations are pure DDL builders and never call an ORM driver.
        const m = new M(null!, null!)
        await m[direction]()
        for (const statement of m.getQueries()) await sql.query(String(statement))
      }
      return Number((await sql.query('SELECT count(*) AS n FROM pg_tables WHERE schemaname=$1',[schema])).rows[0].n)
    }
    assert.equal(await run('up'),10)
    const currentMigration = async (direction: 'up' | 'down') => {
      const m = new Migration20261209093345(null!,null!)
      await m[direction]()
      for (const statement of m.getQueries()) await sql.query(String(statement))
    }
    await currentMigration('down')
    const oldIndex = (await sql.query("SELECT indexdef FROM pg_indexes WHERE schemaname=$1 AND indexname='idx_custom_refund_external_id'",[schema])).rows[0]
    assert.match(oldIndex.indexdef,/\(provider_refund_id\) WHERE/)
    assert.equal((await sql.query("SELECT 1 FROM information_schema.columns WHERE table_schema=$1 AND column_name='captured_at'",[schema])).rowCount,0)
    // Rehydrate real fixture receipts through the previous schema, which omits all v4 fields.
    for (const [table, selector, id] of [
      ['d4u_custom_order','id',fixture.orderId], ['d4u_custom_payment_intent','custom_order_id',fixture.orderId],
      ['d4u_custom_refund','id',fixture.refundId],
    ]) {
      await sql.query(`INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table},to_jsonb(r))).*
        FROM public.${table} r WHERE ${selector}=$1`,[id])
    }
    await sql.query(`UPDATE d4u_custom_payment_intent SET status='captured_pending_allocation', failure_code='ALLOCATION_RETRY',
      expires_at=now()-interval '1 hour', updated_at=now() WHERE status='settled'`)
    await currentMigration('up')
    assert.deepEqual((await sql.query('SELECT provider_family,status FROM d4u_custom_refund')).rows,[{provider_family:'paypal',status:'pending'}])
    assert.equal((await sql.query('SELECT id FROM d4u_custom_payment_intent WHERE captured_at IS NOT NULL')).rowCount,1)
    assert.equal((await sql.query("SELECT id FROM d4u_custom_payment_intent WHERE status='captured_pending_allocation' AND captured_at IS NULL")).rowCount,1)
    assert.deepEqual([await run('down'),await run('up')],[0,10])
    console.log('V4 rollback restored the v3 refund index; upgrade backfilled the refund family and known capture timestamp, retaining the ambiguous retry for PSP time lookup.')
    console.log('All customization migrations up / down / up: 10 / 0 / 10 tables.')
    await sql.query(`CREATE TABLE d4u_payment_contact(target_type text NOT NULL CHECK(target_type IN ('invoice','cart')));
      INSERT INTO d4u_payment_contact VALUES ('cart'),('invoice')`)
    const upgrade = new Migration20261221120000(null!,null!)
    await upgrade.up()
    for (const q of upgrade.getQueries()) await sql.query(String(q))
    await sql.query("INSERT INTO d4u_payment_contact VALUES ('payment_card')")
    assert.equal((await sql.query('SELECT target_type FROM d4u_payment_contact')).rowCount,3)
    await sql.query('SAVEPOINT invalid_contact')
    await assert.rejects(sql.query("INSERT INTO d4u_payment_contact VALUES ('custom_order')"),
      {code:'23514',constraint:'chk_d4u_payment_contact_target_type'})
    await sql.query('ROLLBACK TO SAVEPOINT invalid_contact')
    console.log('Upgraded the two-target contact CHECK, preserved original rows and rejected an invalid target.')
  } finally { await sql.query('ROLLBACK') }
}

async function verifyGatewayLocksAndDelivery(rt: CustomizationRuntime, sql: Client, container: ExecArgs['container'], actor: Actor, email: string) {
  const order = await createCustomDraft(rt, { actor, body: { customer_email: email, product_total_cents: 150000 } })
  const card = await createCombinedPaymentCard(rt,{ actor, body: { items:[{ custom_order_id:order.id,amount_cents:150000 }] } })
  const holder: Actor = { type:'card',id:'token-holder' }
  let probe = true, probes = 0
  const protocol = protocolFixture(async () => {
    if (!probe) return
    // This connection is independent of every writer. NOWAIT exposes lock-held PSP I/O.
    await sql.query('BEGIN')
    try {
      await sql.query('SELECT id FROM d4u_custom_order WHERE id=$1 FOR UPDATE NOWAIT',[order.id])
      await sql.query('SELECT id FROM d4u_custom_payment_card WHERE id=$1 FOR UPDATE NOWAIT',[card.id])
      await sql.query('SELECT id FROM d4u_custom_payment_intent WHERE payment_card_id=$1 FOR UPDATE NOWAIT',[card.id])
      await sql.query('SELECT id FROM d4u_custom_refund WHERE custom_order_id=$1 FOR UPDATE NOWAIT',[order.id])
      probes++
    } finally { await sql.query('ROLLBACK') }
  })
  const runtime: CustomizationRuntime = { ...rt, intentGateway: protocol.gateway }
  const session = (key: string) => createPaymentIntent(runtime,{ actor:holder, id:card.access_token,
    body:{ idempotency_key:key, payment_provider:'paypal_ppcp' } })
  const capture = (id: string) => capturePaymentIntent(runtime,{id,actor:holder,cardToken:card.access_token,body:{}})
  const first = await session('one')
  probe = false
  const duplicates = await Promise.all([session('race'), session('race')])
  assert.equal(duplicates[0].id,duplicates[1].id)
  assert.equal(protocol.orders.size,2)
  // Both external captures already succeeded before their confirmations compete for the same card.
  protocol.paypalNotice(first.session!.order_id)
  protocol.paypalNotice(duplicates[0].session!.order_id)
  const race = await Promise.allSettled([capture(first.id),capture(first.id),capture(duplicates[0].id)])
  const intents = await Promise.all([getIntent(sql,first.id),getIntent(sql,duplicates[0].id)])
  assert.deepEqual(intents.map(i=>i.status).sort(),['settled','unallocated_needs_refund'])
  const winner = intents.find(i=>i.status==='settled')!
  const unallocated = intents.find(i=>i.status==='unallocated_needs_refund')!
  const outcome = await capture(winner.id)
  const rejected = race.filter(r=>r.status==='rejected')
  assert.ok(rejected.length===1 || rejected.length===2)
  for (const r of rejected) assert.equal(r.reason.code,'UNALLOCATED_NEEDS_REFUND')
  for (const r of race) if (r.status==='fulfilled') assert.deepEqual(r.value,outcome)
  assert.equal(unallocated.provider_payment_id,'CAP-'+unallocated.provider_session_id)
  assert.equal((await sql.query('SELECT id FROM d4u_custom_payment_tranche WHERE custom_order_id=$1',[order.id])).rowCount,1)
  const native = outcome.receipts[0].medusa_order_id
  const oldEnabled = process.env.PAID_NOTIFICATIONS_ENABLED, oldCutoff = process.env.PAID_NOTIFICATIONS_START_AT
  try {
    process.env.PAID_NOTIFICATIONS_ENABLED = 'true'
    process.env.PAID_NOTIFICATIONS_START_AT = '2020-01-01T00:00:00Z'
    await enqueuePaidOrder(container,native)
    assert.equal(await contentRecord(notificationKey('test',native,'queue')),undefined)
    // Give each snapshot a fully captured native collection, including the ordinary-order control.
    for (const metadata of [{d4u_ledger_authority:'customization_module'},{order_kind:'custom_bespoke'},{}]) {
      const id = randomUUID(), now = new Date().toISOString()
      const snapshot = {id, display_id:1, total:10, currency_code:'usd', created_at:now, metadata,
        payment_collections:[{captured_amount:10,payments:[{captured_at:now,provider_id:'pp_paypal_paypal',data:{capture_id:'control'}}]}]}
      await enqueuePaidOrder({resolve:()=>({graph:async()=>({data:[snapshot]})})},id)
      assert.equal(Boolean(await contentRecord(notificationKey('test',id,'queue'))),Object.keys(metadata).length === 0)
    }
  } finally {
    if (oldEnabled === undefined) delete process.env.PAID_NOTIFICATIONS_ENABLED
    else process.env.PAID_NOTIFICATIONS_ENABLED = oldEnabled
    if (oldCutoff === undefined) delete process.env.PAID_NOTIFICATIONS_START_AT
    else process.env.PAID_NOTIFICATIONS_START_AT = oldCutoff
  }
  console.log('One fully paid card tranche, one concurrent idempotent session, one unallocated second capture, 0 legacy order_paid queue entries.')
  probe = true
  const beforeRefunds = probes
  await assert.rejects(refundUnallocatedIntent(runtime,{id:unallocated.id,actor,body:{idempotency_key:'return',amount_cents:150000,reason:'Second capture'}}),disabledRefund)
  const command = { id:order.id,actor,body:{idempotency_key:'partial',amount_cents:100,
    tranche_id:outcome.receipts[0].tranche_id,reason:'Adjustment',after_sales_reference:randomUUID()}}
  await assert.rejects(refundOrder(runtime,command),disabledRefund)
  assert.equal(probes,beforeRefunds)
  assert.equal((await sql.query('SELECT refunded_total_cents AS n FROM d4u_custom_order WHERE id=$1',[order.id])).rows[0].n,0)

  const single = await createCustomDraft(rt,{ actor,body:{customer_email:email,product_total_cents:150000} })
  const customer: Actor = { type:'customer',id:single.customer_id }
  const gate = protocolFixture(async () => {
    await sql.query('SELECT id FROM d4u_custom_order WHERE id=$1 FOR UPDATE NOWAIT',[single.id])
    await sql.query('SELECT id FROM d4u_custom_payment_intent WHERE custom_order_id=$1 FOR UPDATE NOWAIT',[single.id])
    probes++
  })
  const solo = { ...rt, intentGateway:gate.gateway }
  const intent = await createPaymentIntent(solo,{id:single.id,actor:customer,body:{amount_cents:200,idempotency_key:'capture',payment_provider:'paypal_ppcp'}})
  const receipt = await capturePaymentIntent(solo,{id:intent.id,actor:customer,body:{}})
  assert.equal(receipt.order.paid_total_cents,200)
  assert.ok(probes>beforeRefunds)
  console.log('Independent PG NOWAIT lock probes passed during session, verification and capture:',probes)

  const seen = new Set<string>()
  const transport: typeof fetch = async (_url,init) => {
    const headers = new Headers(init!.headers), key = headers.get('x-event-key')!
    assert.ok(!seen.has(key),'Concurrent duplicate delivery')
    const signature = createHmac('sha256','fixture').update(headers.get('x-event-timestamp')+'.'+key+'.'+String(init!.body)).digest('hex')
    assert.equal(headers.get('x-event-signature'),'sha256='+signature)
    seen.add(key)
    return new Response(null,{status:204})
  }
  const options = { url:'https://fixture.invalid',secret:'fixture',limit:5,transport }
  // An updatable view scopes the test to this run's events and locks the real
  // underlying outbox rows, even when run against a populated integration database.
  const schema = 'dispatch_' + randomUUID().replace(/-/g,'')
  await sql.query('CREATE SCHEMA ' + schema)
  try {
    const ids = [order.id,card.id,unallocated.id,single.id]
    const view = (await sql.query(`SELECT format(
      'CREATE VIEW %I.d4u_custom_outbox_event AS SELECT * FROM public.d4u_custom_outbox_event WHERE delivery_channel=''webhook'' AND aggregate_id=ANY(%L::text[])',
      $1::text, $2::text[] ) AS ddl`, [schema,ids])).rows[0].ddl
    await sql.query(view)
    const isolated: CustomizationRuntime = { ...rt, transaction: fn => rt.transaction(async tx => {
      await tx.query('SET LOCAL search_path TO ' + schema + ',public')
      await tx.query("SET LOCAL lock_timeout TO '2s'")
      return fn(tx)
    }) }
    const pending = Number((await sql.query(`SELECT count(*) AS n FROM ${schema}.d4u_custom_outbox_event WHERE status='pending' AND deleted_at IS NULL`)).rows[0].n)
    // Hold an abandoned lease on an independent connection. Both reclamation and delivery must skip it.
    const oldest = (await sql.query(`SELECT id,event_key FROM ${schema}.d4u_custom_outbox_event WHERE status='pending' ORDER BY created_at,id LIMIT 1`)).rows[0]
    await sql.query(`UPDATE ${schema}.d4u_custom_outbox_event SET status='processing',locked_at=now()-interval '3 minutes',lock_token='abandoned' WHERE id=$1`,[oldest.id])
    await sql.query('BEGIN')
    try {
      await sql.query(`SELECT id FROM ${schema}.d4u_custom_outbox_event WHERE id=$1 FOR UPDATE`,[oldest.id])
      assert.equal(await dispatchPendingCustomOutboxEvents(isolated,options),Math.min(pending-1,5))
      assert.ok(!seen.has(oldest.event_key))
    } finally { await sql.query('ROLLBACK') }
    while (seen.size<pending) {
      const batches = await Promise.all(Array.from({length:3},()=>dispatchPendingCustomOutboxEvents(isolated,options)))
      assert.ok(batches.some(n=>n>0))
    }
    assert.equal(seen.size,pending)
    assert.equal((await sql.query(`SELECT id FROM ${schema}.d4u_custom_outbox_event WHERE status<>'delivered' AND deleted_at IS NULL`)).rowCount,0)
    console.log('SKIP LOCKED skipped a locked stale lease; 3 concurrent dispatchers delivered',seen.size,'distinct HMAC-verified events, zero duplicates.')
  } finally {
    await sql.query('DROP VIEW IF EXISTS ' + schema + '.d4u_custom_outbox_event')
    await sql.query('DROP SCHEMA ' + schema)
  }
}

export default async function verifyCustomization({ container }: ExecArgs) {
  const rt = customizationRuntime(container)
  const sql = new Client({ connectionString: process.env.DATABASE_URL })
  await sql.connect()
  try {
    await verifyCheckoutCatalog(sql)
    // Oceanpayment limits billing_email to 50 characters.
    const email = `${randomUUID()}@example.test`
    const actor: Actor = { type: 'staff', id: 'phase2a-finance', role: 'finance', is_superadmin: false }
    const draft = (sku?: string) => createCustomDraft(rt, { actor, body: { customer_email: email, product_total_cents: 150000, ...(sku && { sku }) } })
    const pay = (id: string, key: string, reference?: string) => recordCustomPayment(rt, { id, actor,
      body: { idempotency_key: key, amount_cents: 100, note: 'Test register', provider_transaction_id: reference } })
    const anchors = await Promise.all(Array.from({ length: 3 }, () => rt.acl.resolvePhysicalAnchorSku({})))
    assert.equal(new Set(anchors.map(anchor => anchor.physical_variant_id)).size, 1)
    const drafts = [await draft(), await draft(), await draft()]
    const customers = (await sql.query('SELECT id FROM customer WHERE email=$1', [email])).rows
    assert.equal(customers.length, 1)
    assert.deepEqual([...new Set(drafts.map(o => o.customer_id))], [customers[0].id])
    const saved = (await sql.query('SELECT DISTINCT customer_id, variant_id FROM d4u_custom_order WHERE customer_email=$1', [email])).rows
    assert.deepEqual(saved, [{ customer_id: customers[0].id, variant_id: drafts[0].variant_id }])
    const variants = await sql.query('SELECT id FROM product_variant WHERE sku=$1 AND deleted_at IS NULL', [drafts[0].sku])
    assert.deepEqual(variants.rows, [{ id: drafts[0].variant_id }])
    console.log('Sequential drafts:', drafts.length, 'native customers:', customers.length, 'distinct persisted customer/variant pairs:', saved.length)
    const concurrentEmail = 'race-' + email
    const customersInRace = await Promise.all(Array.from({ length: 3 }, () => rt.acl.resolveOrEnsureCustomer({ customer_email: concurrentEmail })))
    assert.equal(new Set(customersInRace.map(c => c.id)).size, 1)
    assert.equal((await sql.query('SELECT id FROM customer WHERE email=$1', [concurrentEmail])).rowCount, 1)
    console.log('Concurrent first resolution of the same email returned one persisted customer.')

    const a = drafts[0], b = drafts[1], c = drafts[2]
    const card = await createCombinedPaymentCard(rt, { actor, body: { expires_at: '2031-07-02',
      items: [a, b].map(o => ({ custom_order_id: o.id, amount_cents: 250 })) } })
    assert.equal(new Date(card.expires_at!).toISOString(), '2031-07-02T00:00:00.000Z')
    const timezone = (await sql.query('SHOW TimeZone')).rows[0].TimeZone
    console.log('PG session timezone:', timezone, 'card expiry:', new Date(card.expires_at!).toISOString())
    const settle = (runtime: CustomizationRuntime) => settleCombinedPaymentCard(runtime, { actor, id: card.id, body: { idempotency_key: 'bundle', note: 'Test register' } })
    let posted = 0
    const failing: CustomizationRuntime = { ...rt, transaction: run => rt.transaction(tx => run({ ...tx, eventSink: { async append() {
      if (++posted === 2) throw new Error('last allocation failed')
    } } })) }
    await assert.rejects(settle(failing), /last allocation failed/)
    assert.equal(posted, 2)
    const readNative = () => sql.query(`SELECT id, metadata, status, deleted_at FROM "order" WHERE metadata->>'custom_order_id'=ANY($1)`, [[a.id, b.id]])
    const rolledBack = (await readNative()).rows
    assert.equal(rolledBack.length, 2)
    // Native orders commit independently. They stay fenced until a retry binds the ledger.
    for (const anchor of rolledBack) {
      assert.equal(anchor.deleted_at, null)
      await assert.rejects(guardNativeOperation(sql, '/admin/orders/' + anchor.id + '/cancel', {}), { httpStatus: 409 })
    }
    assert.equal((await sql.query('SELECT id FROM d4u_custom_payment_tranche WHERE payment_card_id=$1', [card.id])).rowCount, 0)
    assert.equal((await sql.query("SELECT id FROM d4u_custom_order WHERE id=ANY($1) AND status='draft' AND medusa_order_id IS NULL AND paid_total_cents=0", [[a.id, b.id]])).rowCount, 2)
    assert.equal((await sql.query("SELECT id FROM d4u_custom_payment_card WHERE id=$1 AND status='open' AND receipt_json IS NULL", [card.id])).rowCount, 1)
    console.log('Last-allocation rollback left 2 drafts, 0 tranches, 1 open card and 2 protected native orders.')

    await settle(rt)
    await settle(rt)
    const native = (await readNative()).rows.filter(o => !o.deleted_at)
    assert.equal(native.length, 2)
    assert.deepEqual(native.map(o => o.id).sort(), rolledBack.map(o => o.id).sort())
    for (const order of native) {
      assert.equal(order.metadata.d4u_ledger_authority, 'customization_module')
      assert.equal(order.metadata.order_kind, 'custom_bespoke')
    }
    const nativeA = native.find(n => n.metadata.custom_order_id === a.id)!
    await rt.transaction(async tx => {
      await tx.query('SELECT id FROM d4u_custom_order WHERE id=$1 FOR UPDATE', [a.id])
      assert.equal(await tx.promoteDraftToMedusaOrder(a), nativeA.id)
    })
    const nativeOrders = container.resolve<IOrderModuleService>(Modules.ORDER)
    const linkedOrder = await nativeOrders.retrieveOrder(nativeA.id, { select: ['id', 'metadata'] })
    assert.equal(linkedOrder.metadata?.custom_order_id, a.id)
    assert.equal((await sql.query('SELECT medusa_order_id FROM d4u_custom_order WHERE id=$1', [a.id])).rows[0].medusa_order_id, nativeA.id)
    const version = (await sql.query('SELECT version FROM d4u_custom_order WHERE id=$1', [a.id])).rows[0].version
    const cancel = (runtime: CustomizationRuntime) => cancelCustomOrder(runtime, { actor, id: a.id,
      body: { reason: 'Test cancellation', expected_version: version } })
    const unavailable = { ...rt, acl: { ...rt.acl, async cancelMedusaOrder() { throw new Error('native service unavailable') } } }
    await assert.rejects(cancel(unavailable), /native service unavailable/)
    assert.equal((await sql.query('SELECT status FROM d4u_custom_order WHERE id=$1', [a.id])).rows[0].status, 'cancelled')
    await Promise.all([cancel(rt), cancel(rt)])
    assert.equal((await nativeOrders.retrieveOrder(nativeA.id)).status, 'canceled')
    console.log('Retry bound exactly 2 native orders; stored metadata, native idempotency lookup, admin graph and concurrent cancellation retries after a native failure passed.')

    await rt.reader.snapshot(async db => {
      const settings = (await db.query("SELECT current_setting('transaction_read_only') AS ro, current_setting('transaction_isolation') AS isolation")).rows[0]
      assert.deepEqual(settings, { ro: 'on', isolation: 'repeatable read' })
      const balance = async () => (await db.query('SELECT paid_total_cents FROM d4u_custom_order WHERE id=$1', [c.id])).rows[0].paid_total_cents
      assert.equal(await balance(), 0)
      await pay(c.id, 'snapshot-payment')
      assert.equal(await balance(), 0)
      assert.equal((await db.query('SELECT id FROM d4u_custom_payment_tranche WHERE custom_order_id=$1', [c.id])).rows.length, 0)
    })
    assert.equal((await sql.query('SELECT paid_total_cents FROM d4u_custom_order WHERE id=$1', [c.id])).rows[0].paid_total_cents, 100)
    console.log('Read-only repeatable-read snapshot stayed consistent across a concurrent committed payment.')

    const secondCard = await createCombinedPaymentCard(rt, { actor, body: { items: [{ custom_order_id: b.id, amount_cents: 10 }] } })
    const reference = randomUUID()
    const race = await Promise.allSettled([pay(c.id, 'single-claim', reference), settleCombinedPaymentCard(rt, { actor, id: secondCard.id,
      body: { idempotency_key: 'card-claim', provider_transaction_id: reference } })])
    assert.equal(race.filter(r => r.status === 'fulfilled').length, 1)
    assert.equal(race.find(r => r.status === 'rejected')?.reason.httpStatus, 409)
    console.log('Simultaneous card and single-entry receipt claims: one success and one HTTP 409.')

    const products = container.resolve<IProductModuleService>(Modules.PRODUCT)
    const sku = 'TEST-' + randomUUID()
    const metadata = { requires_shipping: true, product_classification: 'physical_custom_jewelry' }
    const product = await products.createProducts({ title: sku, status: 'published', metadata,
      options: [{ title: 'Type', values: ['Ring'] }], variants: [{ title: 'Ring', sku, manage_inventory: false, options: { Type: 'Ring' } }] })
    const physical = await draft(sku)
    const physicalCard = await createCombinedPaymentCard(rt, { actor, body: { items: [{ custom_order_id: physical.id, amount_cents: 20 }] } })
    await products.updateProducts(product.id, { status: 'draft' })
    const invalid = { httpStatus: 422, code: 'PHYSICAL_ANCHOR_UNAVAILABLE' }
    await assert.rejects(pay(physical.id, 'delisted'), invalid)
    await products.updateProducts(product.id, { status: 'published', metadata: { ...metadata, requires_shipping: false } })
    await assert.rejects(settleCombinedPaymentCard(rt, { actor, id: physicalCard.id, body: { idempotency_key: 'non-shipping', note: 'Test register' } }), invalid)
    await products.updateProducts(product.id, { metadata })
    const duringVerification = { ...rt, gateway: { async verifyCapture() {
      await products.updateProducts(product.id, { status: 'draft' })
      return { provider_payment_id: 'test-' + sku }
    } } }
    await assert.rejects(recordCustomPayment(duringVerification, { actor: { type: 'customer', id: physical.customer_id }, id: physical.id,
      body: { amount_cents: 50, idempotency_key: 'catalog-changed', payment_provider: 'paypal_ppcp', receipt_reference: 'synthetic-proof' } }), invalid)
    await products.updateProducts(product.id, { status: 'published' })
    await products.softDeleteProducts([product.id])
    await assert.rejects(createCombinedPaymentCard(rt, { actor, body: { items: [{ custom_order_id: physical.id, amount_cents: 20 }] } }), invalid)
    assert.equal((await sql.query('SELECT id FROM d4u_custom_payment_tranche WHERE custom_order_id=$1', [physical.id])).rowCount, 0)
    console.log('Delisted, non-shipping, deleted and delisted-during-verification anchors each returned HTTP 422; 0 tranches recorded.')
    await verifyGatewayLocksAndDelivery(rt, sql, container, actor, email)
    const receipts = await verifyConcurrentCapture(rt, draft)
    await roundTripMigrations(sql,receipts)
    console.log('Concurrent confirmation sent 1 Capture POST and held the additional debit for review.')
    await verifyInterruptedRecovery(rt, draft)
    console.log('Recovered lost PayPal session and unrecorded capture, reconciled Ocean without a session, expired unpaid orders and accepted a late debit.')
  } finally {
    await sql.end()
  }
}
