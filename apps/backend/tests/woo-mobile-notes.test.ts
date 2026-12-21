import { runMobileRoute } from './woo-mobile-fixture'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { GET } from '../src/api/wp-json/wc/v3/orders/[id]/notes/route'
import { issueWooMobilePassword } from '../src/compat/woo-mobile/auth'
import { database } from '../src/modules/payment-shared/security'
import { nativeReadFixture } from './order-center-fixture'

test('order notes follow staff order access while draft aliases stay private', async t => {
  const env = {...process.env}
  Object.assign(process.env, {
    WOO_MOBILE_ENABLED: 'true', STAFF_ACCESS_ENABLED: 'false', DATABASE_URL: 'postgres://fixture-notes', WOO_COMPAT_TIMEZONE: 'Asia/Shanghai',
  })
  const db = new PGlite()
  t.after(async () => {
    await db.close()
    for (const key of ['WOO_MOBILE_ENABLED', 'STAFF_ACCESS_ENABLED', 'DATABASE_URL', 'WOO_COMPAT_TIMEZONE']) {
      if (env[key] === undefined) delete process.env[key]
      else process.env[key] = env[key]
    }
  })
  await nativeReadFixture(db)
  await db.exec(`CREATE TABLE "user"(id text PRIMARY KEY, email text, first_name text, last_name text, deleted_at timestamptz);
    ALTER TABLE payment ADD amount numeric, ADD canceled_at timestamptz;
    ALTER TABLE "order" ADD billing_address_id text;
    CREATE TABLE d4u_custom_order(medusa_order_id text, deleted_at timestamptz);
    ALTER TABLE d4u_content_record ADD PRIMARY KEY(id), ADD UNIQUE(key), ADD created_at timestamptz, ADD updated_at timestamptz;
    INSERT INTO "user"(id,email) VALUES ('staff-a','staff-a@example.invalid');
    INSERT INTO "order"(id,display_id,metadata,deleted_at) VALUES
      ('own-order',210001,'{"woo_mobile_staff_id":"staff-a","woo_mobile_draft_id":"4000000000000001"}',NULL),
      ('other-order',210002,'{"woo_mobile_staff_id":"staff-b","woo_mobile_draft_id":"4000000000000002"}',NULL),
      ('unassigned-order',210003,'{}',NULL),
      ('custom-order',210004,'{"woo_mobile_staff_id":"staff-a"}',NULL);
    INSERT INTO d4u_custom_order VALUES ('custom-order',NULL);
    INSERT INTO d4u_content_record(id,key,payload) VALUES
      ('own','woo-mobile-order:4000000000000001','{"actor":"staff-a","phase":"issued","number":210001,"amount":{"note":"Private buyer message"}}'),
      ('other','woo-mobile-order:4000000000000002','{"actor":"staff-b","phase":"issued","number":210002}'),
      ('draft','woo-mobile-order:4000000000000003','{"actor":"staff-a","phase":"draft"}');`)
  t.mock.method(database(process.env.DATABASE_URL!), 'query', (sql: string, args: any[]) => db.query(sql, args))
  const staff = { id:'staff-a', email:'staff-a@example.invalid', first_name:'', last_name:'' }
  const device = await issueWooMobilePassword(staff, 'Android fixture')
  const basic = 'Basic ' + Buffer.from(staff.email + ':' + device.password).toString('base64')
  const get = (id: string, authorization?: string) =>
    runMobileRoute(GET, { params: {id}, headers: {authorization} })
  for (const id of ['210001','210002','210003','4000000000000001','4000000000000003']) {
    const res = await get(id, basic)
    assert.equal(res.code, 200)
    assert.deepEqual(res.body, [])
  }
  assert.equal((await get('210001')).code, 401)
  for (const id of ['4000000000000002','210004','999','bad']) {
    assert.equal((await get(id, basic)).code, 404)
  }
  await db.exec(`
    INSERT INTO d4u_content_record(id,key,payload) VALUES
      ('archive','order:210001','{"id":210001,"type":"shop_order","medusa_invoice_id":"own-order"}'),
      ('notes','woo-order-notes:210001','{"order_record_id":"archive","notes":[
        {"id":31,"note":"Order created <b>by CRM</b>","date_created_gmt":"2026-12-19T08:27:53","customer_note":false},
        {"id":32,"note":"Sent & confirmed","date_created_gmt":"2026-12-19T08:27:53","customer_note":true}]}'),
      ('inv','invoice:210001','{"order_id":"own-order","note":"Ring size 7","customer_note":"Ring size 7","token":"PRIVATE","created_at":"2026-12-20T04:57:34Z"}'),
      ('old','order:410','{"id":410}'),
      ('old-notes','woo-order-notes:410','{"order_record_id":"old","notes":[{"id":23,"date_created_gmt":"2025-03-04T13:00:00","note":"Archived"}]}'),
      ('collision','order:210002','{"id":210002}'),
      ('bad-link','woo-order-notes:210003','{"order_record_id":"wrong","notes":[{"id":22,"date_created_gmt":"2025-03-04T13:00:00","note":"PRIVATE"}]}');
    INSERT INTO order_payment_collection VALUES ('own-order','own-collection');
    INSERT INTO payment_collection(id,amount,currency_code) VALUES ('own-collection',1550,'usd');
    INSERT INTO payment_session(id,payment_collection_id,provider_id,data) VALUES
      ('session','own-collection','pp_oceanpayment-klarna_oceanpayment','{"binding":{"trade_id":"PRIVATE","session_id":"session","method":"Klarna"}}');
    INSERT INTO d4u_content_record(id,key,payload,updated_at) VALUES ('receipt','ocean-receipt:session',
      '{"order_number":"session","payment_id":"PRIVATE","methods":"Klarna","payment_status":"1","payment_authType":"1",
        "notice_type":"transaction","response_type":"1","order_amount":"1550.00","order_currency":"USD","signValue":"PRIVATE"}','2026-12-20T06:00:17Z')`)
  async function list(id:string) {
    const res = await get(id,basic)
    assert.equal(res.code,200)
    assert.ok(Array.isArray(res.body))
    return res.body
  }
  const notes = await list('210001')
  assert.deepEqual(notes.map(n => n.note), [
    '已收到 Klarna 的支付成功通知。','Ring size 7','Sent &amp; confirmed','Order created &lt;b&gt;by CRM&lt;/b&gt;'])
  assert.equal(notes[2].customer_note,true)
  assert.equal(notes[2].id,32)
  assert.equal(notes[0].date_created_gmt,'2026-12-20T06:00:17')
  assert.equal(notes[0].date_created,'2026-12-20T14:00:17')
  assert.equal(new Set(notes.map(n => n.id)).size,4)
  assert.doesNotMatch(JSON.stringify(notes), /PRIVATE|Private buyer|已登记收款/)
  assert.deepEqual((await get('4000000000000001',basic)).body,notes)
  assert.equal((await list('410'))[0].note,'Archived')
  assert.equal((await get('210002',basic)).code,409)
  assert.deepEqual((await get('210003',basic)).body,[])
  await db.exec(`
    INSERT INTO d4u_content_record(id,key,payload) VALUES
      ('rows','order:411','{"id":411,"date_created_gmt":"2025-05-01 01:02:03","customer_note":"Ring <8> & gift wrap",
        "billing_email":"legacy@example.invalid","transaction_id":"PRIVATE",
        "addresses":[{"address_type":"billing","address_1":" 14   test ST ","city":"Austin","state":"TX","postcode":"78701","country":"US"},
          {"address_type":"shipping","first_name":"Sample","last_name":"Guest","phone":"555-0123","address_1":"14 Test St",
            "city":"Austin","province":"TX","postal_code":"78701","country_code":"us"}]}'),
      ('rest','order:412','{"id":412,"woo_rest":{"date_created_gmt":"2025-06-02T01:02:03","customer_note":"Fragile",
        "billing":{"address_1":"2 Second St","email":"buyer@example.invalid"},
        "shipping":{"address_1":"1 First St","address_2":"Suite 8","phone":"555-0199"},"order_key":"PRIVATE"}}'),
      ('rest-history','woo-order-notes:412','{"order_record_id":"rest","notes":[{"id":91,
        "note":"Fragile","date_created_gmt":"2025-06-02T01:02:03","customer_note":false}]}'),
      ('billing','order:413','{"id":413,"date_created_gmt":"2025-01-01 00:00:00",
        "addresses":[{"address_type":"billing","address_1":"3 Third St","email":"only@example.invalid"}]}'),
      ('unavailable','order:414','{"id":414,"medusa_invoice_id":"missing","billing_email":"PRIVATE@example.invalid"}');
    INSERT INTO order_address(id,first_name,phone,address_1,city,country_code) VALUES
      ('store-shipping','Shopper','555-0100','4 Fourth St','Denver','us'),('store-billing',NULL,NULL,'5 Fifth St','Denver','us');
    UPDATE "order" SET email='shopper@example.invalid',shipping_address_id='store-shipping',billing_address_id='store-billing',
      metadata='{"checkout_note":"Please leave at reception."}' WHERE id='unassigned-order';`)
  const old = await list('411')
  assert.equal(old.length,2)
  assert.ok(old.every(n=>!n.customer_note && n.date_created_gmt==='2025-05-01T01:02:03'))
  assert.equal(old.find(n=>n.author==='客户留言')?.note,'Ring &lt;8&gt; &amp; gift wrap')
  assert.equal(old.find(n=>n.author==='收件信息')?.note,
    '收件人：Sample Guest\n电话：555-0123\n客户邮箱：legacy@example.invalid\n收件地址：14 Test St, Austin, TX 78701, US')
  assert.deepEqual(await list('411'),old)
  const rest = await list('412')
  assert.equal(rest.length,2)
  assert.equal(rest.find(n=>n.note==='Fragile')?.id,91)
  assert.match(rest.find(n=>n.author==='收件信息')!.note,/客户邮箱：buyer@example.invalid\n收件地址：1 First St, Suite 8\n账单地址：2 Second St/)
  assert.doesNotMatch(JSON.stringify([old,rest]),/PRIVATE/)
  assert.deepEqual((await list('413')).map(n=>n.note),['客户邮箱：only@example.invalid\n账单地址：3 Third St'])
  assert.equal((await get('414',basic)).code,404)
  const storefront = await list('210003')
  assert.equal(storefront.find(n=>n.author==='客户留言')?.note,'Please leave at reception.')
  assert.match(storefront.find(n=>n.author==='收件信息')!.note,/客户邮箱：shopper@example.invalid\n收件地址：4 Fourth St, Denver, US\n账单地址：5 Fifth St, Denver, US/)
  assert.ok(storefront.every(n=>!n.customer_note))
  await db.exec(`UPDATE d4u_content_record SET payload=payload||'{"date_created_gmt":"2025-01-03 01:02:03",
    "addresses":[{"address_type":"shipping","address_1":"Historic St"}]}' WHERE id='archive'`)
  const history = (await list('210001')).find(n=>n.author==='历史收件信息')
  assert.equal(history?.note,'原订单留存信息，发货前请核对\n收件地址：Historic St')
  assert.equal(history?.customer_note,false)
  assert.doesNotMatch(JSON.stringify(await list('4000000000000001')),/Historic St/)
  await db.exec(`UPDATE d4u_content_record SET payload=payload||'{"payment_id":"different"}' WHERE id='receipt';
    UPDATE d4u_content_record SET payload=payload||'{"order_record_id":"stale"}' WHERE id='notes'`)
  assert.deepEqual((await get('210001',basic)).body,[notes[1],history])
  await db.exec(`INSERT INTO payment(id,payment_collection_id,provider_id,captured_at)
    VALUES ('pay','own-collection','pp_paypal_paypal','2026-12-20T08:01:02Z')`)
  assert.equal((await list('210001'))[0].note,'Medusa 已登记收款。')
  assert.doesNotMatch(JSON.stringify(await list('210001')),/Historic St/)
  process.env.STAFF_ACCESS_ENABLED='true'
  await db.exec(`INSERT INTO d4u_content_record(id,key,payload) VALUES
    ('grant','staff:staff-a','{"enabled":true,"pages":["invoices"],"create_invoices":true}')`)
  assert.equal((await get('210001',basic)).code, 200)
  assert.equal((await get('210002',basic)).code, 404)
  assert.equal((await get('410',basic)).code, 404)
  assert.equal((await get('411',basic)).code, 404)
  assert.equal((await get('210003',basic)).code, 404)
  await db.exec('UPDATE "order" SET deleted_at=now() WHERE display_id=210001')
  assert.equal((await get('210001', basic)).code, 404)
  assert.equal((await get('4000000000000001', basic)).code, 404)
})
