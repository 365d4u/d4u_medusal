import type { Pool } from 'pg'

export async function seedNativeOrders(pg:Pool,start:number,end:number,invoice=false,guest=false) {
  const series='generate_series('+start+','+end+') n'
  await pg.query(`INSERT INTO "order"(id,display_id,customer_id,email,currency_code,status,metadata)
    SELECT 'o'||n,n,${guest?'NULL':"'buyer'"},'payer@example.test','usd','pending',jsonb_build_object('is_invoice',${invoice}) FROM ${series};
    INSERT INTO order_summary(id,order_id,version,totals)
    SELECT 's'||n,'o'||n,1,'{"current_order_total":"100","shipping_total":"5"}' FROM ${series};
    INSERT INTO order_line_item(id,title,variant_sku,unit_price,raw_unit_price,product_id,variant_id,product_handle,thumbnail)
    SELECT 'li'||n||k,'Ring','sku'||k,47.50,'{}','prod'||k,'var'||k,'ring-'||k,'https://img.365d4u.com/1.jpg' FROM ${series},generate_series(1,2) k;
    INSERT INTO order_item(id,item_id,order_id,version,quantity,raw_quantity,fulfilled_quantity,shipped_quantity,
      return_requested_quantity,return_received_quantity,return_dismissed_quantity,written_off_quantity)
    SELECT 'it'||n||k,'li'||n||k,'o'||n,1,1,'{}',0,0,0,0,0,0 FROM ${series},generate_series(1,2) k;
    INSERT INTO payment_collection(id,currency_code,amount,raw_amount,captured_amount,status)
    SELECT 'pc'||n,'usd',100,'{}',100,'completed' FROM ${series};
    INSERT INTO order_payment_collection(id,order_id,payment_collection_id)
    SELECT 'l'||n,'o'||n,'pc'||n FROM ${series};
    INSERT INTO payment_session(id,provider_id,currency_code,amount,raw_amount,payment_collection_id)
    SELECT 'ps'||n,'ocean','usd',100,'{}','pc'||n FROM ${series};
    INSERT INTO payment(id,provider_id,currency_code,amount,raw_amount,payment_session_id,payment_collection_id,captured_at,data)
    SELECT 'p'||n,'ocean','usd',100,'{}','ps'||n,'pc'||n,now(),jsonb_build_object('ocean_payment_id','000Tx'||n) FROM ${series};
    INSERT INTO capture(id,payment_id,amount,raw_amount) SELECT 'cap'||n,'p'||n,100,'{}' FROM ${series};
    INSERT INTO d4u_payment_gateway_evidence(business_env,gateway_family,psp_transaction_id,target_type,target_ref,
      session_id,amount_minor,currency_code,allocation_status)
    SELECT 'test','ocean','000Tx'||n,${invoice?"'invoice','o'":"'storefront_checkout','pc'"}||n,'ps'||n,10000,'usd','allocated' FROM ${series}`)
  if (invoice) await pg.query(`INSERT INTO d4u_content_record(id,key,payload)
    SELECT 'inv'||n,'invoice:'||n,jsonb_build_object('order_id','o'||n,'owner_id',${guest?'NULL':"'buyer'"},
      'payment_collection_id','pc'||n,'display_id',n,'currency_code','usd','amount',100) FROM ${series}`)
}
