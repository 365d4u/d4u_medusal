import type { PGlite } from '@electric-sql/pglite'

// Temporary Medusa read tables shadow unrelated fixtures on the same in-memory connection.
// The custom ledger, funds tables, uniqueness constraints and workflows are the real ones.
export async function nativeReadFixture(pg: PGlite) {
  await pg.exec(`
    CREATE TEMP TABLE currency(code text PRIMARY KEY,decimal_digits int,deleted_at timestamptz,updated_at timestamptz DEFAULT now());
    INSERT INTO currency VALUES ('usd',2),('eur',2),('jpy',0);
    CREATE TEMP TABLE "order"(id text PRIMARY KEY,display_id int,customer_id text DEFAULT 'cus_a',email text,
      currency_code text DEFAULT 'usd',metadata jsonb DEFAULT '{}',version int DEFAULT 1,status text DEFAULT 'pending',shipping_address_id text,
      created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),deleted_at timestamptz,is_draft_order boolean DEFAULT false,canceled_at timestamptz);
    CREATE TEMP TABLE order_address(id text PRIMARY KEY,first_name text,last_name text,company text,address_1 text,
      address_2 text,city text,province text,country_code text,postal_code text,phone text,updated_at timestamptz DEFAULT now(),deleted_at timestamptz);
    CREATE TEMP TABLE order_summary(order_id text,version int DEFAULT 1,totals jsonb,deleted_at timestamptz,updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE order_payment_collection(order_id text,payment_collection_id text,deleted_at timestamptz,updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE order_cart(order_id text,cart_id text,deleted_at timestamptz,updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE cart_payment_collection(cart_id text,payment_collection_id text,deleted_at timestamptz,updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE d4u_storefront_checkout_attempt(order_id text,cart_id text,payment_collection_id text,updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE order_credit_line(order_id text,version int,amount numeric,reference text,reference_id text,
      updated_at timestamptz DEFAULT now(),deleted_at timestamptz);
    CREATE TEMP TABLE order_transaction(order_id text,version int,amount numeric,reference text,reference_id text,
      currency_code text DEFAULT 'usd',deleted_at timestamptz,updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE payment_collection(id text PRIMARY KEY,currency_code text DEFAULT 'usd',amount numeric,
      authorized_amount numeric,captured_amount numeric,refunded_amount numeric,status text DEFAULT 'completed',
      updated_at timestamptz DEFAULT now(),deleted_at timestamptz);
    CREATE TEMP TABLE payment_session(id text PRIMARY KEY,payment_collection_id text,provider_id text,status text DEFAULT 'pending',
      data jsonb DEFAULT '{}',created_at timestamptz DEFAULT now(),deleted_at timestamptz,updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE payment(id text PRIMARY KEY,payment_collection_id text,payment_session_id text,provider_id text,
      currency_code text DEFAULT 'usd',data jsonb DEFAULT '{}',created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),deleted_at timestamptz,captured_at timestamptz,canceled_at timestamptz,amount numeric);
    CREATE TEMP TABLE capture(id text PRIMARY KEY,payment_id text,amount numeric,updated_at timestamptz DEFAULT now(),deleted_at timestamptz,created_at timestamptz DEFAULT now());
    CREATE TEMP TABLE refund_reason(id text PRIMARY KEY,label text,code text,updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE refund(id text PRIMARY KEY,payment_id text,amount numeric,status text,idempotency_key text,refund_reason_id text,
      updated_at timestamptz DEFAULT now(),deleted_at timestamptz);
    CREATE TEMP TABLE order_fulfillment(order_id text,fulfillment_id text,deleted_at timestamptz,updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE order_item(order_id text,quantity numeric,fulfilled_quantity numeric DEFAULT 0,
      shipped_quantity numeric DEFAULT 0,delivered_quantity numeric DEFAULT 0,version int DEFAULT 1,
      updated_at timestamptz DEFAULT now(),deleted_at timestamptz,item_id text);
    CREATE TEMP TABLE fulfillment(id text,shipped_at timestamptz,delivered_at timestamptz,canceled_at timestamptz,
      updated_at timestamptz DEFAULT now(),deleted_at timestamptz);
    CREATE TABLE IF NOT EXISTS d4u_content_record(id text,key text,payload jsonb,deleted_at timestamptz);
    CREATE TABLE IF NOT EXISTS d4u_invoice_audit(invoice_number text, source text, operation text, provenance text,
      occurred_at timestamptz, before_value jsonb, after_value jsonb);
    CREATE TEMP TABLE order_line_item(id text,variant_id text,updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE reservation_item(line_item_id text,inventory_item_id text,location_id text,updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE inventory_level(inventory_item_id text,location_id text,updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE product_variant_inventory_item(variant_id text,updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE order_change(order_id text,version int,confirmed_at timestamptz,status text,change_type text,
      deleted_at timestamptz,updated_at timestamptz DEFAULT now());
    INSERT INTO "order"(id,display_id,customer_id,email,metadata) VALUES
      ('ordinary',10001,'cus_a','payer@example.test','{"cd_no":"82","secret":"PRIVATE"}'),
      ('bill',17,'cus_b','payer@example.test','{"is_invoice":true}'),
      ('guest',99,NULL,'a@example.test','{}');
    INSERT INTO "order"(id,display_id,is_draft_order) VALUES ('draft',41,true);
    INSERT INTO order_summary(order_id,totals) VALUES ('ordinary','{"current_order_total":"399.0000"}'),
      ('bill','{"current_order_total":150,"original_order_total":150,"credit_line_total":0,"refunded_total":0}'),
      ('guest','{"current_order_total":30}');
    INSERT INTO d4u_content_record(id,key,payload) VALUES
      ('bill_fixture','invoice:17','{"order_id":"bill","display_id":17,"payment_collection_id":"invoice","amount":"150.00","currency_code":"usd","token":"PRIVATE"}'),
      ('legacy_fixture','order:10001','{"type":"shop_order","id":10001,"total_amount":85,"currency":"USD","status":"wc-paid"}');
    INSERT INTO order_payment_collection VALUES ('ordinary','pc'),('bill','invoice'),('guest','auth');
    INSERT INTO payment_collection(id,amount,authorized_amount,captured_amount,refunded_amount)
      VALUES ('pc',399,399,399,0),('invoice',150,150,150,0),('auth',30,30,0,0);
    INSERT INTO payment_session(id,payment_collection_id,provider_id)
      VALUES ('ps','pc','pp_paypal_paypal'),('ip','invoice','pp_paypal_paypal'),('a','auth','pp_oceanpayment_oceanpayment');
    INSERT INTO payment(id,payment_collection_id,payment_session_id,provider_id,captured_at,data)
      VALUES ('p','pc','ps','pp_paypal_paypal',now(),'{"capture_id":"PRIVATE"}'),
        ('i','invoice','ip','pp_paypal_paypal',now(),'{}'),('authorized','auth','a','pp_oceanpayment_oceanpayment',NULL,'{}');
    INSERT INTO capture VALUES ('cap1','p',99),('cap2','p',300),('cap3','i',150);
  `)
}

export async function linkPromotions(pg: PGlite) {
  await pg.exec(`
    INSERT INTO "order"(id,display_id,customer_id,currency_code,metadata)
    SELECT n.id,82+row_number() OVER (ORDER BY n.id)-1,c.customer_id,c.currency_code,
      jsonb_build_object('custom_order_id',c.id,'order_kind','custom_bespoke','d4u_ledger_authority','customization_module')
    FROM fixture_native_order n JOIN d4u_custom_order c ON c.medusa_order_id=n.id
    ON CONFLICT DO NOTHING`)
}
