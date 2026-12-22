import assert from 'node:assert/strict'
import test from 'node:test'
import { searchCustomers } from '../src/lib/customer-search'
import { allowsStaffRequest, authorizedOrderKinds, previewPermissions, type StaffGrant } from '../src/lib/staff-access'
import { readOrderCenter } from '../src/modules/customization/order-center'
import { redactWooUrl } from '../src/lib/woocommerce-logging'
import { fixture } from './customization-fixture'
import { linkPromotions, nativeReadFixture } from './order-center-fixture'

const grant = (...pages: string[]): StaffGrant => ({
  enabled: true, pages: ['customers', ...pages], super_admin: false,
  create_invoices: false, manage_payment_limit: false,
})
const all = grant('orders','custom-orders','invoices')

test('exact customer tools permissions and URL redaction', () => {
  const search = '/admin/customer-tools/search', issue = '/admin/customer-tools/preview-codes'
  assert.equal(allowsStaffRequest(grant(),'GET',search+'?q=test'),true)
  assert.equal(allowsStaffRequest(grant(),'POST',issue),false)
  assert.equal(allowsStaffRequest(all,'POST',issue),true)
  assert.equal(allowsStaffRequest(all,'GET',issue),false)
  assert.equal(allowsStaffRequest(all,'POST',search),false)
  assert.equal(allowsStaffRequest(all,'GET',search+'/extra'),false)
  assert.equal(allowsStaffRequest({...all,pages:['orders']},'POST',issue),false)
  assert.deepEqual(authorizedOrderKinds({...grant(),super_admin:true}),['standard','custom','invoice'])
  assert.deepEqual(authorizedOrderKinds({...all,enabled:false}),[])
  assert.equal(previewPermissions({...grant(),pages:[],super_admin:true}).allowed_studio_orders,true)
  assert.equal(previewPermissions({...all,enabled:false,super_admin:true}).allowed_studio_orders,false)
  assert.equal(previewPermissions({...all,pages:['custom-orders']}).allowed_studio_orders,false)
  assert.equal(previewPermissions({...grant(),pages:[],super_admin:true}).allowed_chat_history,true)
  for (const denied of [null,grant(),{...all,enabled:false,super_admin:true},{...all,pages:['orders','custom-orders']}])
    assert.equal(previewPermissions(denied).allowed_chat_history,false)
  const issued = previewPermissions(grant('orders'))
  assert.equal(issued.allowed_chat_history,true)
  assert.equal(previewPermissions(all,{...issued,allowed_chat_history:false}).allowed_chat_history,false)
  assert.equal(previewPermissions(grant('invoices'),issued).allowed_chat_history,false)
  assert.equal(redactWooUrl(search+'?q=private%40example.org'),search)
  const exchange = '/api/internal/storefront-preview/exchange'
  assert.equal(redactWooUrl(exchange+'?code=secret'),exchange)
})

test('customer search in PostgreSQL with real Order Center visibility', async t => {
  const { pg, draft, pay } = await fixture()
  t.after(() => pg.close())
  await nativeReadFixture(pg)
  const custom = await draft()
  await pay(custom.id,10000,'deposit')
  await linkPromotions(pg)
  await pg.exec(`
    CREATE TABLE customer(id text PRIMARY KEY, email text, first_name text,last_name text,
      company_name text,phone text,has_account boolean DEFAULT true,
      created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),deleted_at timestamptz);
    INSERT INTO customer(id,email,first_name,last_name,company_name,phone,created_at) VALUES
      ('cus_a','Ann@example.org','Ann  Marie','Lee','A_100% Trade','+1 (415) 555-0198',now()-interval '1 day'),
      ('cus_b','joann@example.org','Jo','Li','Trade A91000','4155550199',now()),
      ('cus_c','Ann@example.org',NULL,NULL,NULL,NULL,now()),
      ('removed','Ann@example.org',NULL,NULL,NULL,NULL,now());
    UPDATE customer SET deleted_at=now() WHERE id='removed';
    UPDATE customer SET has_account=false WHERE id='cus_c';
    UPDATE "order" SET display_id=204819 WHERE id='ordinary';
    INSERT INTO "order"(id,display_id,customer_id,email,deleted_at) VALUES
      ('missing',204820,NULL,'Ann@example.org',NULL),
      ('deleted',204821,'cus_a',NULL,now());
  `)
  const find = (q: string, access = all) => searchCustomers(pg,access,{ q })
  const ids = async (q: string, access = all) => (await find(q,access)).customers.map(c => c.id)
  await t.test('exact email before newer partial email, guest and account stay separate',async () => {
    const result = await find('  aNN@EXAMPLE.ORG  ')
    assert.deepEqual(result.customers.map(c => [c.id,c.order_count]),[['cus_c',0],['cus_a',2],['cus_b',1]])
    assert.equal(result.count,3)
    assert.equal(result.limit,20)
    assert.equal(result.offset,0)
    assert.equal(result.can_preview_orders,true)
    assert.deepEqual(result.authorized_order_kinds,['standard','custom','invoice'])
  })
  await t.test('all words, reverse and collapsed names, literal wildcards, formatted phones',async () => {
    for (const q of ['Marie   Lee','LEe\tann','annmarielee','leeannMarie','Marie Trade','A_100%','%','_',
      '+1 415-555-0198','(415) 555-0198','5550198']) assert.deepEqual(await ids(q),['cus_a'],q)
    assert.deepEqual(await ids('+1 4155550199'),['cus_b'])
    assert.deepEqual(await ids('550198'),[])
    assert.deepEqual(await ids("x' OR true --"),[])
  })
  await t.test('reverse lookup by authorized type and customer_id only',async () => {
    assert.deepEqual(await ids('#204819',grant('orders')),['cus_a'])
    assert.deepEqual(await ids('inV-17',grant('invoices')),['cus_b'])
    for (const q of [custom.order_no,custom.order_no.replace('CO_','co-').toUpperCase()]) {
      assert.deepEqual(await ids(q,grant('custom-orders')),['cus_a'])
      assert.deepEqual(await ids(q,grant('orders')),[])
    }
    assert.deepEqual(await ids('#204819',grant('custom-orders')),[])
    assert.deepEqual(await ids('INV-17',grant('orders')),[])
    for (const q of ['#41','#204820','#204821','INV-204819']) assert.deepEqual(await ids(q),[])
    for (const q of ['#204819','INV-17','CO-123','co_1'])
      await assert.rejects(find(q,grant()),{status:403})
    await assert.rejects(find('',{...all,pages:['orders']}),{status:403})
  })
  await t.test('one query, scoped totals, pagination and null counts without permissions',async () => {
    const spy = t.mock.method(pg,'query')
    const page = await searchCustomers(pg,all,{limit:'1',offset:'1'})
    assert.equal(spy.mock.callCount(),1)
    spy.mock.restore()
    assert.equal(page.count,3)
    assert.equal(page.customers.length,1)
    assert.equal((await searchCustomers(pg,all,{limit:'0'})).limit,1)
    const empty = await searchCustomers(pg,all,{limit:'200',offset:'100'})
    assert.deepEqual([empty.limit,empty.count,empty.customers],[50,3,[]])
    for (const bad of [{offset:'-1'},{q:'a'.repeat(255)},{q:['a']},{limit:'1.2'},{customer_id:'cus_a'}])
      await assert.rejects(searchCustomers(pg,all,bad),{status:400})
    const result = await find('',grant())
    assert.deepEqual(result.authorized_order_kinds,[])
    assert.equal(result.can_preview_orders,false)
    assert.equal(result.allowed_studio_orders,false)
    assert.equal(result.allowed_chat_history,false)
    assert.ok(result.customers.every(c => c.order_count === null))
    for (const access of [grant('orders'),grant('custom-orders'),grant('invoices'),all]) {
      const result = await find('',access)
      assert.equal(result.allowed_studio_orders,access.pages.includes('custom-orders'))
      assert.equal(result.allowed_chat_history,true)
      for (const c of result.customers) {
        const page = await readOrderCenter(pg,{customerId:c.id,kinds:result.authorized_order_kinds,finance:false},{limit:20,offset:0})
        assert.ok('count' in page)
        assert.equal(c.order_count,page.count)
      }
    }
  })
  await t.test('custom links must be valid and unique, even for a different customer with the same email',async () => {
    await pg.query(`UPDATE d4u_custom_order SET order_no='CO-2026-0001' WHERE id=$1`,[custom.id])
    assert.deepEqual(await ids('co_2026-0001'),['cus_a'])
    await pg.query(`UPDATE d4u_custom_order SET source='storefront_self_serve' WHERE id=$1`,[custom.id])
    assert.deepEqual(await ids('INV-82',grant('custom-orders')),['cus_a'])
    assert.deepEqual(await ids('INV-82',grant('invoices')),[])
    await pg.query(`INSERT INTO "order"(id,display_id,metadata)
      SELECT 'duplicate',83,metadata FROM "order" WHERE metadata->>'custom_order_id'=$1`,[custom.id])
    assert.deepEqual(await ids('co_2026-0001'),[])
    await pg.exec(`DELETE FROM "order" WHERE id='duplicate'`)
    await pg.query(`UPDATE d4u_custom_order SET deleted_at=now() WHERE id=$1`,[custom.id])
    assert.deepEqual(await ids('#82'),[])
    await pg.query(`UPDATE d4u_custom_order SET deleted_at=NULL WHERE id=$1`,[custom.id])
    await pg.query(`UPDATE "order" SET customer_id='cus_c' WHERE metadata->>'custom_order_id'=$1`,[custom.id])
    assert.deepEqual(await ids('CO-2026-0001'),[])
    assert.ok((await find('',grant('custom-orders'))).customers.every(c => c.order_count === 0))
  })
})
