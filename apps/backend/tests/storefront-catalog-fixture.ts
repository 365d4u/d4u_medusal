import { productSpecSchema } from '../src/modules/customization/schema-product-spec'
import assert from 'node:assert/strict'
import { storefrontCatalog } from '../src/lib/storefront-catalog'
import { clearStorefrontContextCache } from '../src/lib/storefront-context-cache'
import { database } from '../src/modules/payment-shared/security'
import { parseCatalogProductsQuery } from '../src/shared/contracts'
import { PGlite } from '@electric-sql/pglite'
import { GET as detailRoute } from '../src/api/store/catalog/products/[handle]/route'
import { storefrontPostgres } from './storefront-postgres'
import { migrateFavorites } from './storefront-fixture'

export async function catalogFixture(t, size: number, real = false, pgUrl?: string) {
  clearStorefrontContextCache()
  const isolated = pgUrl ? {pool:database(pgUrl)} : real ? await storefrontPostgres(t) : null
  const pg = isolated ? {query:isolated.pool.query.bind(isolated.pool),exec:(sql:string)=>isolated.pool.query(sql)} : new PGlite()
  if (pg instanceof PGlite) t.after(()=>pg.close())
  const url=pgUrl ?? 'postgres://catalog-route-fixture'
  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL=url
  t.after(()=>{if (previous === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL=previous})
  const reads = {variants:[] as string[],stock:[] as string[],images:[] as string[],prices:[] as string[],reviews:[] as string[],holds:[] as string[]}
  const query = t.mock.method(database(url),'query',(sql,args)=>{
    if (sql.includes('FROM product_variant v LEFT JOIN product_variant_price_set')) reads.variants.push(...args[0])
    if (sql.includes('WITH per_item')) reads.stock.push(...args[0])
    if (sql.includes('DISTINCT ON (i.product_id)')) reads.images.push(...args[0])
    if (sql.includes("key='product-reviews'")) reads.reviews.push(...args[0])
    if (sql.includes('AS variant_reserved')) reads.holds.push(...args[0])
    return pg.query(sql,args)
  })
  await migrateFavorites(pg)
  await pg.exec(productSpecSchema.join(';'))
  await pg.exec(`CREATE TABLE region(id text,currency_code text,created_at timestamptz,deleted_at timestamptz,name text DEFAULT 'USD');
    CREATE TABLE region_country(iso_2 text,display_name text,region_id text,deleted_at timestamptz);
    INSERT INTO region VALUES('r','usd',now(),null);
    CREATE TABLE product(id text PRIMARY KEY,status text,collection_id text,deleted_at timestamptz,
      title text,handle text,subtitle text,description text,created_at timestamptz,metadata jsonb,thumbnail text);
    CREATE TABLE sales_channel(id text PRIMARY KEY,deleted_at timestamptz,is_disabled boolean DEFAULT false,created_at timestamptz DEFAULT now(),name text);
    INSERT INTO sales_channel VALUES('A',null),('B',null);
    CREATE TABLE product_sales_channel(product_id text,sales_channel_id text,deleted_at timestamptz);
    CREATE TABLE product_category(id text,parent_category_id text,is_active boolean,is_internal boolean,deleted_at timestamptz,handle text,name text,rank int,metadata jsonb);
    CREATE TABLE product_category_product(product_id text,product_category_id text);
    CREATE TABLE product_tags(product_id text,product_tag_id text);
    CREATE TABLE product_tag(id text,value text,deleted_at timestamptz);
    CREATE TABLE product_variant(id text PRIMARY KEY,product_id text,sku text,title text,metadata jsonb,allow_backorder boolean,manage_inventory boolean,deleted_at timestamptz,variant_rank int);
    CREATE TABLE product_variant_price_set(variant_id text,price_set_id text,deleted_at timestamptz);
    CREATE TABLE price_set(id text PRIMARY KEY,deleted_at timestamptz);
    CREATE TABLE price(price_set_id text,currency_code text,amount numeric,deleted_at timestamptz);
    CREATE TABLE price_list(id text);
    CREATE TABLE price_preference(id text);
    CREATE TABLE price_rule(id text);
    CREATE TABLE price_list_rule(id text);
    CREATE TABLE product_variant_option(variant_id text,option_value_id text);
    CREATE TABLE product_option_value(id text,option_id text,value text,deleted_at timestamptz);
    CREATE TABLE product_product_option(product_id text,product_option_id text,deleted_at timestamptz,created_at timestamptz DEFAULT now());
    CREATE TABLE product_option(id text,title text,deleted_at timestamptz);
    CREATE TABLE image(id text,product_id text,url text,rank int,deleted_at timestamptz);
    CREATE TABLE product_variant_inventory_item(id text,variant_id text,inventory_item_id text,required_quantity numeric,deleted_at timestamptz);
    CREATE TABLE inventory_item(id text,deleted_at timestamptz);
    CREATE TABLE inventory_level(inventory_item_id text,location_id text,stocked_quantity numeric,reserved_quantity numeric,deleted_at timestamptz);
    CREATE TABLE sales_channel_stock_location(sales_channel_id text,stock_location_id text,deleted_at timestamptz);
    CREATE TABLE d4u_content_record(id text,key text,payload jsonb,deleted_at timestamptz);
    CREATE TABLE d4u_storefront_checkout_attempt(id text,state text,expires_at timestamptz,deleted_at timestamptz);
    CREATE TABLE d4u_catalog_sale_hold(attempt_id text,product_id text,variant_id text,cart_id text,sale_version text,quantity int,status text,expires_at timestamptz,deleted_at timestamptz);
    CREATE TABLE order_cart(cart_id text,order_id text,deleted_at timestamptz);
    INSERT INTO product SELECT 'p'||i,'published','c',NULL,'Product '||i,'p'||i,NULL,NULL,'2026-01-01','{}','thumb' FROM generate_series(1,${size})i;
    INSERT INTO product_sales_channel SELECT id,'A',NULL FROM product;
    INSERT INTO product_variant SELECT 'v'||id,id,'SKU-'||id,'Full','{}',false,true,null FROM product;
    INSERT INTO product_variant_price_set SELECT id,'set-'||id,null FROM product_variant;
    INSERT INTO price_set SELECT price_set_id,null FROM product_variant_price_set`)
  const amounts = new Map<string,[number,number]>()
  const scope:any={catalogPricing:(id,context)=>scope.resolve('pricing').calculatePrices({id},{context}),resolve(name){
    assert.equal(name,'pricing')
    return {calculatePrices:async ({id},context)=>{
      assert.deepEqual(context,{context:{region_id:'r',currency_code:'usd'}})
      reads.prices.push(...id)
      return id.map(id=>{
        const [calculated_amount,original_amount]=amounts.get(id) ?? [25,25]
        return {id,calculated_amount,original_amount}
      })
    }}
  }}
  async function get(input:any={},channels=['A']) {
    for (const ids of Object.values(reads)) ids.length=0
    return (await storefrontCatalog(scope,channels,parseCatalogProductsQuery(input)))!
  }
  async function detail(handle='p1',channels=['A'],params={},key='pk_test') {
    const before = query.mock.callCount()
    const res:any = {code:200,status(code){this.code=code;return this},json(data){this.data=data}}
    await detailRoute({scope,params:{handle},query:params,publishable_key_context:{key,sales_channel_ids:channels}} as any,res)
    return {code:res.code,data:res.data,sql:query.mock.callCount()-before}
  }
  return {pg,reads,scope,get,detail,amounts,queries:query.mock}
}
