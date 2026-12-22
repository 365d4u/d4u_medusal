import assert from 'node:assert/strict'
import test from 'node:test'
import { readOrderCenter, readStaffOrderWindow } from '../src/modules/customization/order-center'
import { type OrderAccess } from '../src/adapters/order-center-query'
import { ORDER_FILTERS, parseOrderQuery } from '../src/shared/contracts'
import { fixture } from './customization-fixture'
import { nativeReadFixture } from './order-center-fixture'

test('staff windows preserve order, access, amounts and count without publishing page totals', async t => {
  const { pg } = await fixture()
  t.after(() => pg.close())
  await nativeReadFixture(pg)
  await pg.exec(`INSERT INTO "order"(id,display_id,metadata,currency_code) VALUES
      ('orphan',310,'{"custom_order_id":"absent"}','eur'),('unpriced',311,'{}','jpy');
    INSERT INTO "order"(id,display_id,status) VALUES ('hiddenDraft',313,'draft');
    UPDATE "order" SET created_at='2026-01-01';
    INSERT INTO refund(id,payment_id,amount,status) VALUES ('r','p',7,'succeeded')`)
  const all: OrderAccess = { customerId:null, kinds:[...ORDER_FILTERS.order_kind], finance:true, manage:true }
  const actors: OrderAccess[] = [all, {...all,kinds:['standard'],manage:false,readSelfServe:true},
    {...all,kinds:['invoice']}, {...all,kinds:['custom']}, {...all,kinds:[],manage:false,readSelfServe:true}]
  for (const actor of actors) {
    for (const offset of [0,2,4,10]) {
      const query = {limit:2,offset}
      const full = await readOrderCenter(pg,actor,query)
      assert.ok('orders' in full)
      const page = await readStaffOrderWindow(pg,actor,query)
      assert.deepEqual(page,{ orders:full.orders,count:full.count,limit:2,offset,totals_deferred:true })
    }
  }
  for (const input of [{q:'x'}, {payment_status:'settled'}, {order_kind:'standard'}, {risk_status:'review'}]) {
    await assert.rejects(readStaffOrderWindow(pg,all,parseOrderQuery(input)),{ code:'INVALID_ORDER_QUERY' })
  }
  await assert.rejects(readStaffOrderWindow(pg,{...all,customerId:'cus_a'},parseOrderQuery({})),{code:'INVALID_ORDER_QUERY'})
})
