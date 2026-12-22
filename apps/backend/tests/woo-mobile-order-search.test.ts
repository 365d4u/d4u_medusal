import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { listOptions } from '../src/lib/woocommerce-contract'
import { WooRepository } from '../src/lib/woocommerce-repository'
import { mobileOrderDates, mobileOrderSearchOptions, orderSearchPredicate } from '../src/compat/woo-mobile/order-search'

const androidFields = 'id,date_created_gmt,date_modified_gmt'

test('Android 26.1 search options accept offset and comma-separated follow-up IDs', () => {
  assert.deepEqual(mobileOrderSearchOptions({search:' pendant ',_fields:androidFields,offset:'60',include:'200010, 200011'}),
    {search:'pendant',offset:60,include:['200010','200011'],exclude:[],summaryOnly:true})
  for (const q of [{search:['all']},{search:'bad\0text'},{offset:'-1'},{offset:'1.2'},{include:'200000,invalid'}]) {
    assert.throws(() => mobileOrderSearchOptions(q), {code:'rest_invalid_param'})
  }
})

test('native and archived orders search only visible order data before paging, counts and ID detail fetch', async () => {
  const db = new PGlite()
  const conn = {query:(s:string,p?:any[])=>db.query(s,p),release(){}}
  const repo = new WooRepository({resolve:()=>{throw Error('The Android summary pass must not hydrate full orders.')}}, {...conn,connect:async()=>conn}, 'UTC')
  const list = (q:Record<string,any>, owner?:string) => {
    const {zone,modifiedAfter} = mobileOrderDates(q,'America/New_York')
    const {search, ...filters} = mobileOrderSearchOptions({_fields:androidFields,...q})
    return repo.list({...listOptions(q,zone), modifiedAfter, ...filters},owner,{term:search,predicate:orderSearchPredicate})
  }
  try {
    await db.exec(`CREATE TABLE "order"(id text PRIMARY KEY,display_id int,status text DEFAULT 'pending',is_draft_order boolean DEFAULT false,
      metadata jsonb DEFAULT '{}',version int DEFAULT 1,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),deleted_at timestamptz,
      email text, billing_address_id text, shipping_address_id text);
      ALTER TABLE "order" ADD COLUMN currency_code text DEFAULT 'usd';
      CREATE TABLE payment_session(id text,payment_collection_id text,provider_id text,status text,data jsonb,deleted_at timestamptz);
      CREATE TABLE order_summary(order_id text,version int,totals jsonb,deleted_at timestamptz);
      CREATE TABLE d4u_custom_order(medusa_order_id text,deleted_at timestamptz);
      CREATE TABLE order_payment_collection(order_id text,payment_collection_id text,deleted_at timestamptz);
      CREATE TABLE payment_collection(id text,amount numeric,captured_amount numeric,refunded_amount numeric,authorized_amount numeric,deleted_at timestamptz);
      CREATE TABLE payment(id text,payment_collection_id text,captured_at timestamptz,deleted_at timestamptz,
        canceled_at timestamptz,created_at timestamptz,data jsonb,provider_id text);
      CREATE TABLE order_address(id text PRIMARY KEY,first_name text,last_name text,company text,phone text,deleted_at timestamptz,
        address_1 text,address_2 text,city text,province text,postal_code text,country_code text);
      CREATE TABLE order_item(order_id text,version int,item_id text,deleted_at timestamptz);
      CREATE TABLE order_line_item(id text PRIMARY KEY,title text,product_title text,variant_title text,deleted_at timestamptz);
      CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text UNIQUE,payload jsonb,deleted_at timestamptz);
      INSERT INTO "order"(id,display_id,email,billing_address_id,metadata) VALUES
        ('own',200010,'customer@example.invalid','addr','{"woo_mobile_staff_id":"A","secret":"private marker"}'),
        ('other',200011,'other@example.invalid',null,'{"woo_mobile_staff_id":"B"}'),
        ('own-admin',200012,'mine-from-admin@example.invalid',null,'{"invoice_created_by":"A"}'),
        ('custom',200013,'custom-native@example.invalid',null,'{"invoice_created_by":"A"}');
      INSERT INTO d4u_custom_order VALUES ('custom',NULL);
      INSERT INTO order_address VALUES ('addr','Sofia','Diaz','Jewelry LLC','+1 (415) 555-0165',null,
        '42 Daisy Drive','Unit 28','Baytown','California','94107','US');
      INSERT INTO order_payment_collection VALUES ('own','collection',null);
      INSERT INTO payment VALUES ('captured','collection',now(),null,null,now(),'{"capture_id":"CAP-123-SUCCESS","secret":"private capture marker"}'),
        ('retry','collection',null,null,now(),now(),'{"capture_id":"abandoned-attempt"}');
      INSERT INTO order_item VALUES ('own',1,'fee',null),('own',1,'old',now()),('other',1,'other-fee',null);
      INSERT INTO order_line_item VALUES ('fee','Custom 50%_pendant',null,null,null),('old','removed item',null,null,null),('other-fee','Shared pendant',null,null,null);`)
    const add = (id:number, value:Record<string,unknown>) => db.query('INSERT INTO d4u_content_record(id,key,payload) VALUES($1,$2,$3)',
      ['archive'+id,'order:'+id,JSON.stringify({id,type:'shop_order',status:'wc-pending',date_created_gmt:'2020-01-01T10:00:00',...value})])
    await add(101,{date_updated_gmt:'2020-02-01T09:00:00',billing_email:'archive@example.invalid',transaction_id:'WC-raw-archive-ref',addresses:[{address_type:'shipping',first_name:'Lin',last_name:'Qian',phone:'+86 010-123456-200010',city:'Shanghai',postcode:'200032',address_1:'48 Green Lane'}],
      items:[{type:'fee',name:'Archive Pendant'},{type:'shipping',name:'private marker'}]})
    await add(102,{billing_email:'stale@example.invalid',items:[{type:'fee',name:'replaced item'}],
      woo_rest:{number:'ALPHA-102',transaction_id:'WC-new-snapshot-ref',billing:{email:'new@example.invalid',first_name:'Rosie',last_name:'Wong',address_2:'Wellington House',postcode:'NE1 5AF'},line_items:[{name:'Starlight Pendant'}],fee_lines:[]},transaction_id:'stale-reference'})
    const search = async (q:string,owner?:string) => (await list({search:q,orderby:'id',order:'asc'},owner)).orders.map(i=>i.id)
    for (const q of ['#200010','200010','SOFIA DIAZ','CUSTOMER@','4155550165','%_','pEndaNt','Daisy Drive','unit 28','baytown','California','94107','Jewelry LLC','123-success']) {
      assert.deepEqual(await search(q,'A'),[200010],q)
    }
    for (const q of ['other@','archive@','removed item','private marker','private capture marker','abandoned-attempt','200011','Green Lane','new-snapshot-ref']) assert.deepEqual(await search(q,'A'),[],q)
    assert.deepEqual(await search('mine-from-admin','A'),[200012])
    assert.deepEqual(await search('mine-from-admin','B'),[])
    assert.deepEqual(await search('custom-native'),[])
    assert.deepEqual(await search('custom-native','A'),[])
    assert.deepEqual(await search('pendant'),[101,102,200010,200011])
    assert.deepEqual(await search('200010'),[200010])
    assert.deepEqual(await search('010123456200010'),[101])
    assert.deepEqual(await search('#200010'),[200010])
    assert.deepEqual(await search('LIN QIAN'),[101])
    assert.deepEqual(await search('(010)123456'),[101])
    assert.deepEqual(await search('Rosie Wong'),[102])
    assert.deepEqual(await search('ALPHA-102'),[102])
    assert.deepEqual(await search('new@example'),[102])
    for (const q of ['Green Lane','Shanghai','200032','raw-archive-ref']) assert.deepEqual(await search(q),[101],q)
    for (const q of ['Wellington House','NE1 5AF','new-snapshot-ref']) assert.deepEqual(await search(q),[102],q)
    for (const q of ['stale@example','stale-reference','replaced item','private marker','missing']) assert.deepEqual(await search(q),[],q)
    const q = {search:'pendant',orderby:'id',order:'asc',per_page:2}
    const first = await list(q), second = await list({...q,offset:2}), empty = await list({...q,page:3})
    assert.deepEqual(first.orders.map(i=>i.id),[101,102])
    assert.deepEqual(Object.keys(first.orders[0]).sort(), ['id','date_created_gmt','date_modified_gmt'].sort())
    assert.equal(second.total,4); assert.equal(second.pages,2)
    assert.deepEqual(second.orders.map(i=>i.id),[200010,200011])
    assert.equal(empty.total,4); assert.deepEqual(empty.orders,[])
    const restricted = await list({include:'200011, 200010, 101',exclude:'101'},'A')
    assert.equal(restricted.total,1); assert.equal(restricted.orders[0].id,200010)
    const data = await list({...q,_fields:'',include:'101'})
    assert.equal(data.orders[0].fee_lines[0].name,'Archive Pendant')
    const dateFilters={dates_are_gmt:'true',after:'2020-01-01T09:59:59',before:'2020-01-02T00:00:00',modified_after:'2020-02-01T08:59:59'}
    assert.deepEqual((await list(dateFilters)).orders.map(i=>i.id),[101])
    assert.deepEqual((await list({...dateFilters,modified_after:'2020-02-01T09:00:00'})).orders,[])
    assert.deepEqual((await list({...dateFilters,dates_are_gmt:'false'})).orders,[])
    assert.deepEqual((await list(dateFilters,'A')).orders,[])
    await add(200011, {})
    assert.deepEqual(await search('pendant','A'), [200010])
    await assert.rejects(repo.detail('200011','A'),{status:404})
    await assert.rejects(list(q),{code:'woocommerce_order_id_conflict'})
  } finally { await db.close() }
})
