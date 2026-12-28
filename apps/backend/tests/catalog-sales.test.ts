import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { asValue } from 'awilix'
import { Modules, PriceListStatus, createMedusaContainer } from '@medusajs/framework/utils'
import { database } from '../src/modules/payment-shared/security'
import catalogSalesHandler, { deactivateSalePriceLists } from '../src/subscribers/catalog-sales'

const reopenedTotals = new Map<string, number | boolean | number[]>([
  ['reenabled', 3], ['zero-quota', 0], ['expired', 3], ['boolean-quota', true], ['array-quota', [1]],
])
for (const scenario of ['success', 'retry', ...reopenedTotals.keys(), 'already-disabled', 'unrelated-failure']) {
  test(`catalog sales exhausts quota once and drains pending price list (${scenario})`, async t => {
    const url = 'postgres://catalog-sales-fixture-' + scenario
    const prevDb = process.env.DATABASE_URL
    process.env.DATABASE_URL = url
    const pg = new PGlite()
    const pool = database(url)
    await pg.exec(`
      CREATE TABLE d4u_content_record(id text PRIMARY KEY, key text, payload jsonb, created_at timestamptz, updated_at timestamptz, deleted_at timestamptz);
      CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
      CREATE TABLE product(id text PRIMARY KEY, metadata jsonb, updated_at timestamptz, deleted_at timestamptz);
      CREATE TABLE product_variant(id text PRIMARY KEY, product_id text, metadata jsonb, deleted_at timestamptz);
      INSERT INTO product_variant VALUES ('silver','prod_seckill_2','{"catalog_pricing":{"sale":{"price":77}}}',null);
    `)
    await pg.query(
      `INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now())`,
      ['cfg_parity', 'settings:catalog-parity', JSON.stringify({ enabled: true, activated_at: '2026-01-01T00:00:00Z' })]
    )
    await pg.query(
      `INSERT INTO product(id,metadata,updated_at) VALUES($1,$2,now())`,
      [
        'prod_seckill_1',
        JSON.stringify({
          legacy: {
            parity_version: 1,
            sale_price_list_id: 'plist_sale_1',
            seckill: { enabled: true, total: 2, sold: 5, price: 99 },
          },
        }),
      ]
    )
    await pg.query(
      `INSERT INTO product(id,metadata,updated_at) VALUES($1,$2,now())`,
      [
        'prod_seckill_2',
        JSON.stringify({
          legacy: {
            parity_version: 1,
            sale_price_list_id: 'plist_sale_2',
            seckill: { enabled: true, total: 5, sold: 1, price: 88 },
          },
        }),
      ]
    )

    const executedSql: string[] = []
    const query = async (sql: string, args?: any[]) => {
      executedSql.push(sql)
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [], rowCount: 0 }
      return pg.query(sql, args)
    }
    t.mock.method(pool, 'query', query)
    t.mock.method(pool, 'connect', async () => ({ query, release() {} }))

    const updatedPriceLists: any[] = []
    const pricingState = new Map<string, { id: string; status: string }>([
      ['plist_sale_1', { id: 'plist_sale_1', status: PriceListStatus.ACTIVE }],
      ['plist_sale_2', { id: 'plist_sale_2', status: PriceListStatus.ACTIVE }],
    ])
    const reopened = reopenedTotals.has(scenario)
    const totalAfterDrain = reopenedTotals.get(scenario) ?? 0
    let failOnce = scenario === 'retry' || reopened
    const pricingService = {
      listPriceLists: async ({ id }: { id: string[] }) =>
        id.map(item => pricingState.get(item)).filter(Boolean),
      updatePriceLists: async (data: any[]) => {
        if (failOnce || (scenario === 'unrelated-failure' && data.some(list => list.id === 'plist_sale_1'))) {
          failOnce = false
          throw new Error('Simulated pricing workflow failure')
        }
        updatedPriceLists.push(data)
        for (const entry of data) {
          const cur = pricingState.get(entry.id)
          if (cur) cur.status = entry.status
        }
        return data
      },
    }

    const orderData = {
      id: 'order_seckill_1',
      created_at: '2026-06-01T00:00:00Z',
      currency_code: 'usd', total: 286,
      items: [
        { product_id: 'prod_seckill_1', quantity: 2, unit_price: 99 },
        { product_id: 'prod_seckill_1', quantity: 3, unit_price: 199 },
        { product_id: 'prod_seckill_2', variant_id:'silver', quantity: 1, unit_price: 77 },
        { product_id: 'prod_seckill_2', variant_id:'silver', quantity: 4, unit_price: 88 },
      ],
      payment_collections: [{ captured_amount: 286 }],
    }
    const container = createMedusaContainer()
    container.register(Modules.PRICING, asValue(pricingService))
    container.register(Modules.EVENT_BUS, asValue({
      emit: async () => {},
      releaseGroupedEvents: async () => {},
      clearGroupedEvents: async () => {},
    }))
    container.register(
      'query',
      asValue({
        graph: async () => ({ data: [structuredClone(orderData)] }),
      })
    )

    try {
      const event = { event: { name: 'order.placed', data: { id: orderData.id } }, container } as any
      const pending = () => pg.query<{ deleted_at: string | null }>(
        "SELECT deleted_at FROM d4u_content_record WHERE key='catalog-price-list-pending:plist_sale_1'"
      )
      if (scenario === 'unrelated-failure') {
        const captured = { ...event, event: { name: 'payment.captured', data: { id: 'pay_new' } } }
        await pg.exec(`
          CREATE TABLE order_payment_collection(order_id text,payment_collection_id text,deleted_at timestamptz);
          CREATE TABLE payment(id text,payment_collection_id text,deleted_at timestamptz);
          INSERT INTO payment(id,payment_collection_id) VALUES ('pay_new','collection_new');
        `)
        await pg.query("INSERT INTO order_payment_collection(order_id,payment_collection_id) VALUES ($1,'collection_new')", [orderData.id])
        orderData.items = [{ product_id: 'prod_seckill_2', quantity: 2, unit_price: 88 }]
        await pg.query("UPDATE product SET metadata=jsonb_set(metadata, '{legacy,seckill,enabled}', 'false') WHERE id='prod_seckill_1'")
        await pg.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$1,$2)', [
          'catalog-price-list-pending:plist_sale_1', JSON.stringify({ product_id: 'prod_seckill_1' }),
        ])
        const errors = t.mock.method(console, 'error', () => {})
        for (let delivery = 0; delivery < 2; delivery++) {
          await assert.rejects(() => catalogSalesHandler(captured), /deactivation failed/)
          const sale = (await pg.query<{ sale: unknown }>("SELECT metadata->'legacy'->'seckill' AS sale FROM product WHERE id='prod_seckill_2'")).rows[0].sale
          assert.deepEqual(sale, { enabled: true, total: 3, sold: 3, price: 88 })
          const paid = await pg.query('SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL', ['catalog-paid:' + orderData.id])
          assert.deepEqual(paid.rows, [{ payload: { order_id: orderData.id } }])
          assert.deepEqual((await pending()).rows, [{ deleted_at: null }])
        }
        assert.ok(errors.mock.calls.some(call => String(call.arguments[0]).includes('plist_sale_1')))
        return
      }
      if (scenario === 'already-disabled') {
        await pg.query(`UPDATE product SET metadata=jsonb_set(metadata, '{legacy,seckill}', '{"enabled":false,"total":0,"sold":5}')
                        WHERE id='prod_seckill_1'`)
      }
      if (failOnce) {
        const errors = t.mock.method(console, 'error', () => {})
        await assert.rejects(() => catalogSalesHandler(event), /deactivation failed/)
        assert.ok(errors.mock.calls.some(call => String(call.arguments[0]).includes('plist_sale_1')))
        assert.deepEqual((await pending()).rows, [{ deleted_at: null }])
        assert.equal(pricingState.get('plist_sale_1')?.status, PriceListStatus.ACTIVE)
        if (reopened) {
          const sale = { enabled: true, sold: 7, total: totalAfterDrain, end_ts: scenario === 'expired' ? 1 : 0 }
          await pg.query("UPDATE product SET metadata=jsonb_set(metadata, '{legacy,seckill}', $1::jsonb) WHERE id='prod_seckill_1'", [JSON.stringify(sale)])
        }
      }

      await catalogSalesHandler(event)
      assert.ok((await pending()).rows[0].deleted_at)
      // No raw SQL touches native price_list table
      assert.equal(
        executedSql.some(sql => /\bprice_list\b/i.test(sql)),
        false,
        'must never execute raw SQL against price_list table'
      )

      // Product 1 quota reached 0 -> disabled and price list deactivated via workflow
      const prod1 = (await pg.query('SELECT metadata FROM product WHERE id=$1', ['prod_seckill_1'])).rows[0] as any
      assert.equal(prod1.metadata.legacy.seckill.sold, scenario==='already-disabled' ? 5 : 7)
      assert.deepEqual(prod1.metadata.legacy.seckill.total, totalAfterDrain)
      assert.equal(prod1.metadata.legacy.seckill.enabled, reopened)

      // Product 2 quota still > 0 -> remains enabled and price list stays active
      const prod2 = (await pg.query('SELECT metadata FROM product WHERE id=$1', ['prod_seckill_2'])).rows[0] as any
      assert.equal(prod2.metadata.legacy.seckill.sold, 2)
      assert.equal(prod2.metadata.legacy.seckill.total, 4)
      assert.equal(prod2.metadata.legacy.seckill.enabled, true)

      const expectedUpdates = scenario === 'reenabled' ? [] : [[{ id: 'plist_sale_1', status: PriceListStatus.DRAFT }]]
      assert.deepEqual(updatedPriceLists, expectedUpdates)
      assert.equal(pricingState.get('plist_sale_1')?.status, scenario === 'reenabled' ? PriceListStatus.ACTIVE : PriceListStatus.DRAFT)
      assert.equal(pricingState.get('plist_sale_2')?.status, PriceListStatus.ACTIVE)

      // Repeated event for same order is deduplicated and does not double-deduct
      await catalogSalesHandler(event)
      const prod2After = (await pg.query('SELECT metadata FROM product WHERE id=$1', ['prod_seckill_2'])).rows[0] as any
      assert.equal(prod2After.metadata.legacy.seckill.sold, 2)
      assert.equal(prod2After.metadata.legacy.seckill.total, 4)
      assert.deepEqual(updatedPriceLists, expectedUpdates)

      // Missing / soft-deleted or already-draft price lists are safely skipped
      await deactivateSalePriceLists(container, scenario === 'reenabled' ? ['plist_deleted'] : ['plist_deleted', 'plist_sale_1'])
      assert.deepEqual(updatedPriceLists, expectedUpdates)
      if (scenario === 'success') {
        // A later checkout reuses the same ledger entry for a new campaign on the same list.
        pricingState.get('plist_sale_1')!.status = PriceListStatus.ACTIVE
        await pg.query(`UPDATE product SET metadata=jsonb_set(metadata, '{legacy,seckill}', '{"enabled":true,"total":1,"sold":7,"price":99}')
                        WHERE id='prod_seckill_1'`)
        orderData.id = 'order_seckill_next'
        await catalogSalesHandler({ ...event, event: { name: 'order.placed', data: { id: orderData.id } } })
        const ledger = (await pending()).rows
        assert.equal(ledger.length, 1)
        assert.ok(ledger[0].deleted_at)
        assert.equal(updatedPriceLists.length, 2)
        assert.equal(pricingState.get('plist_sale_1')?.status, PriceListStatus.DRAFT)
      }
    } finally {
      if (prevDb === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = prevDb
      await pg.close()
      await pool.end()
    }
  })
}
