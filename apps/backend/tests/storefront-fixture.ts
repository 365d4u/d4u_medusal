import type { AccountWork } from '../src/modules/customer-account/database'
import { PGlite } from '@electric-sql/pglite'
import { Migration20261210230000 as V9 } from '../src/modules/storefront-checkout/migrations/Migration20261210230000'
import type { Connection } from '../src/modules/customization/store'

export async function migrateV9(db: Connection, direction: 'up'|'down') {
  const m = new V9(null!,null!)
  await m[direction]()
  await db.query('BEGIN')
  try {
    for (const sql of m.getQueries()) await db.query(String(sql))
    await db.query('COMMIT')
  } catch (error) { await db.query('ROLLBACK'); throw error }
}

export async function checkoutFixture() {
  const pg = new PGlite()
  await migrateV9(pg,'up')
  await pg.exec(`CREATE TABLE cart(id text PRIMARY KEY,sales_channel_id text,deleted_at timestamptz);
    CREATE TABLE product(id text PRIMARY KEY,metadata jsonb,deleted_at timestamptz);
    CREATE TABLE product_variant(id text PRIMARY KEY,metadata jsonb,deleted_at timestamptz);
    CREATE TABLE d4u_content_record(id text,key text,payload jsonb,deleted_at timestamptz);
    CREATE TABLE payment_session(id text PRIMARY KEY,payment_collection_id text,provider_id text,status text,data jsonb,deleted_at timestamptz);
    CREATE TABLE payment(payment_session_id text,captured_at timestamptz,deleted_at timestamptz);
    CREATE TABLE order_cart(cart_id text,order_id text,deleted_at timestamptz);
    CREATE TABLE cart_payment_collection(cart_id text,payment_collection_id text,deleted_at timestamptz);
    INSERT INTO cart VALUES ('cart','channel',null);
    INSERT INTO product VALUES ('prod','{"legacy":{"seckill":{"enabled":true,"price":10,"total":1}}}',null);
    INSERT INTO product_variant VALUES ('var','{"catalog_pricing":{"regular_price":20}}',null);
    INSERT INTO cart_payment_collection VALUES ('cart','pc',null)`)
  const work: AccountWork = {query:pg.query.bind(pg),lock:async()=>{},transaction:fn=>pg.transaction(fn)}
  return {pg,work}
}
export function saleCart(id='cart') {
  return {id,region_id:'r',sales_channel_id:'channel',currency_code:'usd',email:'customer@example.test',total:10,
    shipping_address:{first_name:'Test',last_name:'Buyer',city:'Town',address_1:'Road',country_code:'us'},shipping_methods:[{amount:0,shipping_option_id:'ship'}],
    payment_collection:undefined as any,
    items:[{id:'line',product_id:'prod',variant_id:'var',quantity:1,unit_price:10,
      product:{status:'published',metadata:{legacy:{seckill:{enabled:true,price:10,total:1}}}},
      variant:{title:'Full',metadata:{catalog_pricing:{regular_price:20}},calculated_price:{calculated_amount:10,original_amount:20}}}]}
}
