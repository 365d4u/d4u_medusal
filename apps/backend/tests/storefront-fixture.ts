import { Migration20261223110000 as ReturnTokens } from '../src/modules/storefront-checkout/migrations/Migration20261223110000'
import { Migration20261215133000 as Favorites } from '../src/modules/legacy-content/migrations/Migration20261215133000'
import { Migration20261224010000 as GuestFavorites } from '../src/modules/legacy-content/migrations/Migration20261224010000'
import { productSpecSchema } from '../src/modules/customization/schema-product-spec'
import { Migration20261213000000 as V11 } from '../src/modules/storefront-checkout/migrations/Migration20261213000000'
import type { AccountWork } from '../src/modules/customer-account/database'
import { PGlite } from '@electric-sql/pglite'
import { Migration20261210230000 as V9 } from '../src/modules/storefront-checkout/migrations/Migration20261210230000'
import type { Connection } from '../src/modules/customization/store'

// Use the identical priced, unmanaged import for the catalog and both checkout APIs.
export const importedHighCustomSku = {
  productId:'prod', variantId:'var', sku:'IMPORTED-14K', title:'Default', price:10,
  productMetadata:{legacy:{is_ready_to_ship:false,category_slugs:['high-custom']}},
}

export async function migrateFavorites(db: Connection, direction: 'up'|'down' = 'up') {
  for (const Migration of direction==='up' ? [Favorites,GuestFavorites] : [GuestFavorites,Favorites]) {
    const migration = new Migration(null!,null!)
    await migration[direction]()
    for (const sql of migration.getQueries()) await db.query(String(sql))
  }
}

export async function migrateV9(db: Connection, direction: 'up'|'down') {
  if (direction === 'up') for (const sql of productSpecSchema) await db.query(sql)
  return migrateCheckout(db,direction,V9)
}

export async function migrateCheckout(db: Connection,direction: 'up'|'down', Migration: typeof V9 = V11) {
  const m = new Migration(null!,null!)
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
  await migrateCheckout(pg,'up')
  await migrateCheckout(pg,'up',ReturnTokens)
  await pg.exec(`CREATE TABLE cart(id text PRIMARY KEY,sales_channel_id text,deleted_at timestamptz);
    CREATE TABLE product(id text PRIMARY KEY,metadata jsonb,deleted_at timestamptz,status text DEFAULT 'published');
    CREATE TABLE product_variant(id text PRIMARY KEY,metadata jsonb,deleted_at timestamptz,product_id text DEFAULT 'prod',title text DEFAULT 'Full',sku text);
    CREATE TABLE cart_line_item(cart_id text,product_id text,variant_id text,deleted_at timestamptz,quantity int,unit_price numeric);
    CREATE TABLE product_option_value(id text,value text,option_id text,deleted_at timestamptz);
    CREATE TABLE product_option(id text,title text,deleted_at timestamptz);
    CREATE TABLE product_variant_option(variant_id text,option_value_id text);
    CREATE TABLE product_category(id text,parent_category_id text,is_active boolean,deleted_at timestamptz,handle text);
    CREATE TABLE product_category_product(product_id text,product_category_id text);
    CREATE TABLE d4u_content_record(id text,key text,payload jsonb,deleted_at timestamptz);
    CREATE TABLE payment_session(id text PRIMARY KEY,payment_collection_id text,provider_id text,status text,data jsonb,deleted_at timestamptz,created_at timestamptz DEFAULT now());
    CREATE TABLE payment(payment_session_id text,captured_at timestamptz,deleted_at timestamptz,data jsonb);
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
  const address = {first_name:'Test',last_name:'Buyer',city:'Town',address_1:'Road',country_code:'us',phone:'+12125552345',province:'CA',postal_code:'90001'}
  return {id,region_id:'r',sales_channel_id:'channel',currency_code:'usd',email:'customer@example.test',total:10,
    shipping_address:address,billing_address:{...address},shipping_methods:[{amount:0,shipping_option_id:'ship'}],
    payment_collection:undefined as any,
    items:[{id:'line',product_id:'prod',variant_id:'var',quantity:1,unit_price:10,
      product:{status:'published',metadata:{legacy:{seckill:{enabled:true,price:10,total:1}}}},
      variant:{title:'Full',metadata:{catalog_pricing:{regular_price:20}},calculated_price:{calculated_amount:10,original_amount:20}}}]}
}
