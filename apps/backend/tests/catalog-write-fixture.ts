import { productSpecSchema } from '../src/modules/customization/schema-product-spec'
import { pricingSchema } from './catalog-http-fixture'

// Small embedded fixture for the CLI's ordinary test suite. The separate
// PG17 round-trip test runs against the installed native migrations.
export const catalogWriteSchema = `
  CREATE SCHEMA cli;
  SET search_path TO cli,public;
  CREATE TABLE product(id text PRIMARY KEY,handle text UNIQUE,title text,status text,description text,subtitle text,
    collection_id text,thumbnail text,metadata jsonb,created_at timestamptz DEFAULT now(),updated_at timestamptz,deleted_at timestamptz);
  CREATE TABLE image(id text PRIMARY KEY,product_id text,url text,rank int,updated_at timestamptz,deleted_at timestamptz);
  CREATE TABLE product_variant(id text PRIMARY KEY,product_id text,sku text UNIQUE,title text,variant_rank int,
    metadata jsonb,manage_inventory boolean,allow_backorder boolean,updated_at timestamptz,deleted_at timestamptz);
  CREATE TABLE product_option(id text PRIMARY KEY,title text,is_exclusive boolean,deleted_at timestamptz);
  CREATE TABLE product_option_value(id text PRIMARY KEY,option_id text,value text,deleted_at timestamptz,UNIQUE(option_id,value));
  CREATE TABLE product_product_option(id text,product_id text,product_option_id text,created_at timestamptz,deleted_at timestamptz);
  CREATE TABLE product_product_option_value(id text,product_product_option_id text,product_option_value_id text,deleted_at timestamptz);
  CREATE TABLE product_variant_option(variant_id text,option_value_id text,PRIMARY KEY(variant_id,option_value_id));
  CREATE TABLE price_set(id text PRIMARY KEY,deleted_at timestamptz);
  CREATE TABLE product_variant_price_set(id text,variant_id text,price_set_id text,deleted_at timestamptz);
  CREATE TABLE price(price_set_id text,currency_code text,amount numeric,updated_at timestamptz,deleted_at timestamptz);
  CREATE TABLE price_list(id text,title text,description text,metadata jsonb,updated_at timestamptz);
  CREATE TABLE price_rule(id text);
  CREATE TABLE price_list_rule(id text);
  CREATE TABLE price_preference(id text);
  ${pricingSchema}
  CREATE TABLE inventory_item(id text PRIMARY KEY,sku text UNIQUE,title text,description text,requires_shipping boolean,deleted_at timestamptz);
  CREATE TABLE product_variant_inventory_item(id text,variant_id text,inventory_item_id text,required_quantity numeric,deleted_at timestamptz);
  CREATE TABLE inventory_level(id text,inventory_item_id text,location_id text,stocked_quantity numeric,reserved_quantity numeric DEFAULT 0,
    raw_stocked_quantity jsonb,raw_reserved_quantity jsonb,raw_incoming_quantity jsonb,updated_at timestamptz,deleted_at timestamptz,
    UNIQUE(inventory_item_id,location_id));
  CREATE TABLE product_category(id text,name text,handle text,parent_category_id text,is_active boolean,deleted_at timestamptz);
  CREATE TABLE product_tag(id text,value text,deleted_at timestamptz);
  CREATE TABLE product_collection(id text,handle text,title text,deleted_at timestamptz);
  CREATE TABLE product_category_product(product_id text,product_category_id text,PRIMARY KEY(product_id,product_category_id));
  CREATE TABLE product_tags(product_id text,product_tag_id text,PRIMARY KEY(product_id,product_tag_id));
  CREATE TABLE product_shipping_profile(id text,product_id text,shipping_profile_id text);
  CREATE TABLE product_sales_channel(id text,product_id text,sales_channel_id text,updated_at timestamptz,deleted_at timestamptz,
    PRIMARY KEY(product_id,sales_channel_id));
  CREATE TABLE shipping_profile(id text,type text,deleted_at timestamptz);
  CREATE TABLE sales_channel(id text,name text,is_disabled boolean DEFAULT false,deleted_at timestamptz);
  CREATE TABLE store(id text,default_location_id text,created_at timestamptz,deleted_at timestamptz);
  CREATE TABLE stock_location(id text,name text,deleted_at timestamptz);
  CREATE TABLE region(id text,name text,currency_code text,created_at timestamptz,deleted_at timestamptz);
  CREATE TABLE region_country(region_id text,iso_2 text,display_name text,deleted_at timestamptz);
  ${productSpecSchema.join(';')};
  INSERT INTO product_category VALUES ('cat_rings','Rings','rings','parent',true),('high','High','high-custom',null,true);
  INSERT INTO product_tag VALUES ('gold','Gold');
  INSERT INTO product_collection VALUES ('col','aurora','Aurora');
  INSERT INTO sales_channel VALUES ('sc_1','365D4U Storefront');
  INSERT INTO shipping_profile VALUES ('sp','default');
  INSERT INTO store VALUES ('store','loc');
  INSERT INTO stock_location VALUES ('loc','Warehouse');
`
