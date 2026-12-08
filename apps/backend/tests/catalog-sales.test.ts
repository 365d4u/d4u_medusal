import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { asValue } from 'awilix'
import { Modules, PriceListStatus, createMedusaContainer } from '@medusajs/framework/utils'
import { database } from '../src/modules/payment-shared/security'
import catalogSalesHandler, { deactivateSalePriceLists } from '../src/subscribers/catalog-sales'

test('catalogSalesHandler deducts seckill quota atomically and deactivates price list via official workflow when exhausted', async t => {
  const url = 'postgres://catalog-sales-fixture'
  const prevDb = process.env.DATABASE_URL
  process.env.DATABASE_URL = url
  const pg = new PGlite()
  const pool = database(url)
  await pg.exec(`
    CREATE TABLE d4u_content_record(id text PRIMARY KEY, key text, payload jsonb, created_at timestamptz, updated_at timestamptz, deleted_at timestamptz);
    CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
    CREATE TABLE product(id text PRIMARY KEY, metadata jsonb, updated_at timestamptz, deleted_at timestamptz);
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
  const pricingService = {
    listPriceLists: async ({ id }: { id: string[] }) =>
      id.map(item => pricingState.get(item)).filter(Boolean),
    updatePriceLists: async (data: any[]) => {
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
    total: 286,
    items: [
      { product_id: 'prod_seckill_1', quantity: 2 },
      { product_id: 'prod_seckill_2', quantity: 1 },
    ],
    payment_collections: [{ captured_amount: 286 }],
  }
  const container = createMedusaContainer()
  container.register(Modules.PRICING, asValue(pricingService))
  container.register(
    'query',
    asValue({
      graph: async () => ({ data: [structuredClone(orderData)] }),
    })
  )

  try {
    await catalogSalesHandler({
      event: { name: 'order.placed', data: { id: orderData.id } },
      container: container as any,
    } as any)

    // No raw SQL touches native price_list table
    assert.equal(
      executedSql.some(sql => /\bprice_list\b/i.test(sql)),
      false,
      'must never execute raw SQL against price_list table'
    )

    // Product 1 quota reached 0 -> disabled and price list deactivated via workflow
    const prod1 = (await pg.query('SELECT metadata FROM product WHERE id=$1', ['prod_seckill_1'])).rows[0] as any
    assert.equal(prod1.metadata.legacy.seckill.sold, 7)
    assert.equal(prod1.metadata.legacy.seckill.total, 0)
    assert.equal(prod1.metadata.legacy.seckill.enabled, false)

    // Product 2 quota still > 0 -> remains enabled and price list stays active
    const prod2 = (await pg.query('SELECT metadata FROM product WHERE id=$1', ['prod_seckill_2'])).rows[0] as any
    assert.equal(prod2.metadata.legacy.seckill.sold, 2)
    assert.equal(prod2.metadata.legacy.seckill.total, 4)
    assert.equal(prod2.metadata.legacy.seckill.enabled, true)

    assert.deepEqual(updatedPriceLists, [[{ id: 'plist_sale_1', status: PriceListStatus.DRAFT }]])
    assert.equal(pricingState.get('plist_sale_1')?.status, PriceListStatus.DRAFT)
    assert.equal(pricingState.get('plist_sale_2')?.status, PriceListStatus.ACTIVE)

    // Repeated event for same order is deduplicated and does not double-deduct
    await catalogSalesHandler({
      event: { name: 'order.placed', data: { id: orderData.id } },
      container: container as any,
    } as any)
    const prod2After = (await pg.query('SELECT metadata FROM product WHERE id=$1', ['prod_seckill_2'])).rows[0] as any
    assert.equal(prod2After.metadata.legacy.seckill.sold, 2)
    assert.equal(prod2After.metadata.legacy.seckill.total, 4)
    assert.equal(updatedPriceLists.length, 1)

    // Missing / soft-deleted or already-draft price lists are safely skipped
    await deactivateSalePriceLists(container, ['plist_deleted', 'plist_sale_1'])
    assert.equal(updatedPriceLists.length, 1)
  } finally {
    if (prevDb === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = prevDb
    await pg.close()
    await pool.end()
  }
})
