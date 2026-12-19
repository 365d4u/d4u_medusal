import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { wooMobileStats } from '../src/compat/woo-mobile/analytics'
import { mobileProductsReportRows, productsLeaderboard, topSellingProducts } from '../src/compat/woo-mobile/leaderboards'
import { database } from '../src/modules/payment-shared/security'
import { GET as revenueRoute } from '../src/api/wp-json/wc-analytics/reports/revenue/stats/route'
import { GET as ordersRoute } from '../src/api/wp-json/wc-analytics/reports/orders/stats/route'
import { GET as productReportRoute } from '../src/api/wp-json/wc-analytics/reports/products/route'

test('mobile revenue and order stats group native payments and Woo history by local date and permission', async t => {
  const db = new PGlite()
  const saved = process.env.DATABASE_URL
  process.env.DATABASE_URL = 'postgres://mobile-analytics-fixture'
  t.after(async () => { await db.close(); if (saved === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL=saved })
  t.mock.method(database(process.env.DATABASE_URL), 'query', (sql:string,args:any[]) => db.query(sql,args))
  await db.exec(`
    CREATE TABLE "order"(id text,display_id int,version int,metadata jsonb,currency_code text,created_at timestamptz,is_draft_order boolean DEFAULT false,deleted_at timestamptz);
    CREATE TABLE d4u_custom_order(medusa_order_id text,deleted_at timestamptz);
    CREATE TABLE order_summary(order_id text,version int,totals jsonb,deleted_at timestamptz);
    CREATE TABLE order_payment_collection(order_id text,payment_collection_id text,deleted_at timestamptz);
    CREATE TABLE payment_collection(id text,amount numeric,deleted_at timestamptz);
    CREATE TABLE payment(id text,payment_collection_id text,amount numeric,captured_at timestamptz,deleted_at timestamptz);
    CREATE TABLE capture(id text,payment_id text,amount numeric,created_at timestamptz,deleted_at timestamptz);
    CREATE TABLE refund(id text,payment_id text,amount numeric,created_at timestamptz,deleted_at timestamptz);
    CREATE TABLE order_item(order_id text,item_id text,version int,unit_price numeric,quantity numeric,deleted_at timestamptz);
    CREATE TABLE order_line_item(id text,unit_price numeric,is_tax_inclusive boolean,deleted_at timestamptz);
    CREATE TABLE order_line_item_adjustment(item_id text,amount numeric,is_tax_inclusive boolean,deleted_at timestamptz);
    CREATE TABLE order_line_item_tax_line(item_id text,rate numeric,deleted_at timestamptz);
    CREATE TABLE d4u_content_record(key text,payload jsonb,deleted_at timestamptz);
    CREATE TABLE d4u_invoice_audit(invoice_number text,source text,after_value jsonb,before_value jsonb,operation text,occurred_at timestamptz);
    INSERT INTO "order"(id,display_id,version,metadata,currency_code,created_at) VALUES
      ('native',11,1,'{"woo_mobile_staff_id":"a","woo_mobile_fees":[{}]}','usd','2026-01-01 03:00Z'),
      ('admin',12,1,'{"invoice_created_by":"a"}','usd','2026-01-02 03:00Z'),
      ('other',13,1,'{"woo_mobile_staff_id":"b"}','usd','2026-01-02 03:00Z'),
      ('pending',14,1,'{"woo_mobile_staff_id":"a"}','usd','2026-01-02 03:00Z'),
      ('custom',15,1,'{"invoice_created_by":"a"}','usd','2026-01-02 03:00Z');
    INSERT INTO d4u_custom_order(medusa_order_id) VALUES ('custom');
    INSERT INTO order_summary SELECT id,version,jsonb_build_object('current_order_total',CASE id WHEN 'native' THEN 50 WHEN 'admin' THEN 24 ELSE 8 END),NULL FROM "order";
    INSERT INTO order_payment_collection SELECT id,'pc-'||id,NULL FROM "order";
    INSERT INTO payment VALUES ('p1','pc-native',50,'2026-01-02 00:00Z'),('p2','pc-admin',24,'2026-01-02 03:00Z'),('p3','pc-other',8,'2026-01-02 02:00Z'),('p4','pc-pending',8,NULL),
      ('p5','pc-custom',8,'2026-01-02 03:00Z');
    INSERT INTO capture VALUES ('c1','p1',20,'2026-01-01 15:59:59Z'),('c2','p1',30,'2026-01-01 16:00Z'),('c3','p4',1,'2026-01-02 02:00Z');
    INSERT INTO refund VALUES ('r1','p1',10,'2026-01-02 15:59:59.999Z'),('r2','p1',40,'2026-01-03 15:00Z');
    INSERT INTO order_item VALUES ('native','l1',1,NULL,1),('admin','l2',1,NULL,2);
    INSERT INTO order_line_item VALUES ('l1',50,false),('l2',11,true);
    INSERT INTO order_line_item_tax_line VALUES ('l2',10);
    INSERT INTO order_line_item_adjustment VALUES ('l2',2.2,true);
    INSERT INTO d4u_invoice_audit VALUES ('11','order','{"status":"completed"}','{"status":"pending"}','UPDATE','2026-01-04 02:00Z');
  `)
  const archive = async (id:number, obj:object) => db.query('INSERT INTO d4u_content_record(key,payload) VALUES ($1,$2)', ['order:'+id,JSON.stringify({id,currency:'USD',...obj})])
  const legacy = {type:'shop_order',status:'wc-paid',total_amount:'75',tax_amount:'5',payment_date:'2026-01-02T00:05:00Z',
    date_created_gmt:'2026-01-01 01:00:00',items:[{type:'line_item',metadata:{_qty:'3'}},{type:'coupon',metadata:{discount_amount:'2'}},{type:'shipping',metadata:{cost:'10'}}]}
  await archive(1,legacy)
  await archive(2,{type:'shop_order_refund',parent_order_id:1,total_amount:'-9',tax_amount:'-1',date_created_gmt:'2026-01-02 08:00:00',items:[{type:'line_item',metadata:{_qty:'-1'}}]})
  await archive(3,{...legacy,payment_date:null,status:'wc-completed'})
  await archive(4,{...legacy,currency:'GBP'})
  await archive(5,{...legacy,payment_date:null,status:'wc-pending'})
  await archive(6,{...legacy,payment_date:null,status:'wc-failed'})
  await archive(7,{type:'shop_order_refund',parent_order_id:6,total_amount:'-14',date_created_gmt:'2026-01-02 08:00:00'})
  await archive(8,{...legacy,payment_date:'2025-01-01T00:00:00Z',date_created_gmt:'2025-01-01 00:00:00'})
  await archive(9,{type:'shop_order_refund',parent_order_id:8,total_amount:'-75',date_created_gmt:'2026-01-05 08:00:00'})
  const opts = {after:'2026-01-02T00:00:00',before:'2026-01-02T23:59:59',interval:'hour',per_page:'100',order:'asc'}
  const stats = (params:any,owner?:string) => wooMobileStats(params,owner,'Asia/Shanghai',new Date('2026-01-02T08:00:00Z'))
  const report = await stats(opts)
  assert.equal(report.intervals?.length,24)
  assert.deepEqual(report.totals,{orders_count:4,num_items_sold:4,gross_sales:140,total_sales:138,net_revenue:118,avg_order_value:34,refunds:19})
  assert.deepEqual(report.intervals?.[0],{interval:'2026-01-02 00',date_start:'2026-01-02 00:00:00',date_end:'2026-01-02 00:59:59',
    subtotals:{orders_count:1,num_items_sold:0,gross_sales:50,total_sales:50,net_revenue:50,avg_order_value:50,refunds:0}})
  assert.equal(report.intervals?.[1].subtotals.orders_count,0)
  assert.equal(report.intervals?.[23].subtotals.net_revenue,-10)
  const iosChart = await stats({after:opts.after,before:opts.before,interval:'hour',per_page:24,
    fields:['orders_count','num_items_sold','total_sales','gross_sales','net_revenue','avg_order_value'],force_cache_refresh:'true'})
  assert.deepEqual(iosChart.totals,report.totals)
  assert.deepEqual(iosChart.intervals,report.intervals?.slice().reverse())
  for (const bucket of iosChart.intervals!) {
    // DateFormatter.Stats.dateTimeFormatter on iOS uses a space even though the request uses T.
    assert.match(bucket.date_start,/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
    assert.match(bucket.date_end,/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
  }
  const owner = await stats(opts,'a')
  assert.deepEqual(owner.totals,{orders_count:2,num_items_sold:2,gross_sales:70,total_sales:64,net_revenue:58,avg_order_value:34,refunds:10})
  assert.equal((await stats(opts,'b')).totals.total_sales,8)
  assert.equal((await stats(opts,'unknown')).totals.total_sales,0)
  assert.equal((await stats({...opts,currency:'gbp'})).totals.total_sales,75)
  assert.equal((await stats({...opts,after:'2026-01-01T00:00:00',before:'2026-01-01T23:59:59'})).totals.orders_count,0)
  const older = await stats({...opts,date_type:'date_created',after:'2026-01-01T00:00:00',before:'2026-01-01T23:59:59'})
  assert.equal(older.totals.total_sales,200)
  const complete = await stats({...opts,date_type:'date_completed',after:'2026-01-04T00:00:00',before:'2026-01-04T23:59:59'})
  assert.equal(complete.totals.orders_count,1)
  const next = await stats({...opts,after:'2026-01-03T00:00:00',before:'2026-01-03T23:59:59'},'a')
  assert.equal(next.totals.total_sales,-40)
  assert.equal(next.totals.avg_order_value,0)
  const full = await stats({...opts,after:'2026-01-05T00:00:00',before:'2026-01-05T23:59:59'})
  assert.deepEqual(full.totals,{orders_count:0,num_items_sold:-3,gross_sales:0,total_sales:-75,net_revenue:-60,avg_order_value:0,refunds:75})
  const page = await stats({...opts,per_page:2,page:2,order:'desc'})
  assert.deepEqual(page.intervals?.map(i=>i.interval),['2026-01-02 21','2026-01-02 20'])
  assert.deepEqual(page.totals,report.totals)
  assert.deepEqual(await stats({after:opts.after,interval:'year',_fields:'totals'}),{totals:report.totals})
  assert.deepEqual((await stats({...opts,interval:'year',page:10000000})).intervals,[])
  await assert.rejects(stats({...opts,date_type:'invalid'}),{code:'rest_invalid_param'})
  await assert.rejects(stats({...opts,before:'2026-01-01T00:00:00'}),{code:'rest_invalid_param'})
  assert.equal(revenueRoute,ordersRoute)
  const flag = process.env.WOO_MOBILE_ENABLED
  process.env.WOO_MOBILE_ENABLED = 'true'
  t.after(() => { if (flag === undefined) delete process.env.WOO_MOBILE_ENABLED; else process.env.WOO_MOBILE_ENABLED=flag })
  const res = { code:0, setHeader(){}, status(code:number){this.code=code; return this}, json(){} }
  await revenueRoute({headers:{},query:opts},res)
  assert.equal(res.code,401)
  res.code=0
  await productReportRoute({headers:{},query:opts},res)
  assert.equal(res.code,401)

  await t.test('product ranking combines catalog sales, skips fees and honors employee scope and returns',async () => {
    await db.exec(`
      CREATE TABLE product(id text PRIMARY KEY,title text,status text,metadata jsonb,thumbnail text,deleted_at timestamptz);
      CREATE TABLE "return"(id text,order_id text,received_at timestamptz,canceled_at timestamptz,deleted_at timestamptz);
      CREATE TABLE return_item(return_id text,item_id text,received_quantity numeric,deleted_at timestamptz);
      ALTER TABLE order_line_item ADD COLUMN product_id text;
      INSERT INTO product(id,title,status,metadata,thumbnail) VALUES ('prod-42','Ring & Chain','published','{"legacy_id":42}','/images/ring.jpg?width=100&fit=inside'),('prod-43','Earring','published','{"legacy_id":43}',NULL);
      UPDATE order_line_item SET product_id='prod-42';
      INSERT INTO "return" VALUES ('ret-1','admin','2026-01-02T12:00:00Z');
      INSERT INTO return_item VALUES ('ret-1','l2',1);
      INSERT INTO order_line_item(id,unit_price,is_tax_inclusive,product_id) VALUES ('l3',8,false,'prod-43');
      INSERT INTO order_item(order_id,item_id,version,quantity) VALUES ('other','l3',1,1),('pending','l3',1,20),('custom','l3',1,1);
      UPDATE d4u_content_record SET payload=jsonb_set(payload,'{items,0,metadata}',(payload#>'{items,0,metadata}')||'{"_product_id":"42","_line_total":"60.00"}')
        WHERE key='order:1';
      UPDATE d4u_content_record SET payload=jsonb_set(payload,'{items,0,metadata}',(payload#>'{items,0,metadata}')||'{"_product_id":"42","_line_total":"-8"}')
        WHERE key='order:2';
    `)
    const rank = async (owner?:string, q=opts) => (await topSellingProducts(q,owner,'Asia/Shanghai')).map(row =>
      ({id:Number(row.id),title:row.title,quantity:Number(row.quantity),total:Number(row.total)}))
    const all = await rank()
    assert.deepEqual(all,[{id:42,title:'Ring & Chain',quantity:3,total:61},{id:43,title:'Earring',quantity:1,total:8}])
    assert.deepEqual(await rank('a'),[{id:42,title:'Ring & Chain',quantity:1,total:9}])
    assert.deepEqual(await rank('b'),[{id:43,title:'Earring',quantity:1,total:8}])
    assert.deepEqual(await rank('unknown'),[])
    assert.deepEqual(await rank(undefined,{...opts,after:'2026-08-01T00:00:00',before:'2026-08-01T23:59:59'}),[])
    const board = productsLeaderboard(all,'https://shop.invalid')
    assert.equal(board.id,'products')
    assert.match(String(board.rows[0][0].display),/products=42">Ring &amp; Chain<\/a>/)
    assert.equal(board.rows[0][1].value,3)
    assert.equal(board.rows[0][2].value,61)
    assert.deepEqual(productsLeaderboard([],'https://shop.invalid').rows,[])
    const iosQuery = {after:opts.after,before:opts.before,per_page:5,orderby:'items_sold',order:'desc',extended_info:'true'}
    const iosReport = mobileProductsReportRows(await topSellingProducts(iosQuery,undefined,'Asia/Shanghai'),'https://shop.invalid')
    assert.deepEqual(iosReport,[
      {product_id:42,items_sold:3,net_revenue:61,extended_info:{name:'Ring & Chain',image:'<img src="https://shop.invalid/images/ring.jpg?width=100&amp;fit=inside" />'}},
      {product_id:43,items_sold:1,net_revenue:8,extended_info:{name:'Earring'}},
    ])
    assert.deepEqual(mobileProductsReportRows(await topSellingProducts(iosQuery,'unknown','Asia/Shanghai'),'https://shop.invalid'),[])
  })
})
