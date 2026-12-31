import { ensureGenericCustomProduct, genericHandle } from '../../src/lib/generic-custom-product'
import { invoicePayPath } from '../../src/lib/invoices'
import { randomUUID } from 'node:crypto'
import { sign } from 'jsonwebtoken'
import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { Modules } from '@medusajs/framework/utils'
import { database } from '../../src/modules/payment-shared/security'
import { runD4uMigrations } from '../../src/lib/d4u-migrations'
import { readOrderCenter } from '../../src/modules/customization/order-center'
import { parseOrderQuery, type PaymentBillsListResponse } from '../../src/shared/contracts'

jest.setTimeout(120000)
const env: Record<string,string> = {
  BUSINESS_ENVIRONMENT:'test', STAFF_ACCESS_ENABLED:'true', FEISHU_DEFAULT_ROLE:'manual',
  PAID_NOTIFICATIONS_ENABLED:'false', ANALYTICS_ZERNIO_ENABLED:'false', STOREFRONT_URL:'https://localhost',
}
const root = '/admin/payment-bills'
const native = 'medusa_invoice', legacy = 'woo_legacy'
const today = `date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'`

medusaIntegrationTestRunner({
  env,
  testSuite: ({ api, getContainer, dbConfig }) => {
    env.DATABASE_URL = dbConfig.clientUrl
    afterEach(async ()=>{ await database(dbConfig.clientUrl).end() })

    it('reconciles both staff scopes, replays, migration, refunds and mixed PDFs against the Medusa schema',async ()=>{
      const db = database(dbConfig.clientUrl), scope = getContainer()
      await runD4uMigrations(db)
      // Required even for the empty-list query, before the billing fixtures are inserted.
      await db.query(`CREATE TABLE IF NOT EXISTS d4u_invoice_audit(id bigserial PRIMARY KEY, invoice_number text, actor_name_snapshot text,
        provenance text, actor text, source text, operation text, before_value jsonb, after_value jsonb, occurred_at timestamptz DEFAULT now())`)
      async function staff(pages: string[], super_admin = false) {
        const user = await scope.resolve(Modules.USER).createUsers({email:randomUUID()+'@example.test'})
        await db.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)',
          [randomUUID(),'staff:'+user.id,{enabled:true,super_admin,pages}])
        const token = sign({actor_id:user.id,actor_type:'user',auth_identity_id:randomUUID()},
          scope.resolve('configModule').projectConfig.http.jwtSecret!)
        return {headers:{authorization:'Bearer '+token},validateStatus:()=>true}
      }
      const admin = await staff([],true), invoices = await staff(['invoices']), orders = await staff(['orders'])
      const both = await staff(['invoices','orders']), neither = await staff(['products'])
      const list = async (params: Record<string,unknown> = {}, actor = admin): Promise<PaymentBillsListResponse>=>{
        const res = await api.get(root,{...actor,params})
        expect(res.status).toBe(200)
        return res.data
      }
      expect((await api.get(root,{validateStatus:()=>true})).status).toBe(401)
      expect((await api.get(root,neither)).status).toBe(403)
      expect((await list()).total).toBe(0)
      expect((await list({},orders)).total).toBe(0)
      await db.query(`
        INSERT INTO currency(code,symbol,symbol_native,name,decimal_digits,raw_rounding)
          VALUES('usd','$','$','Dollar',2,'{}') ON CONFLICT DO NOTHING;
        INSERT INTO "order"(id,display_id,email,currency_code,metadata)
          SELECT 'ord_'||i,200026+i,'owner@example.test','usd',jsonb_build_object('is_invoice',true,
            'invoice_created_by',CASE WHEN i=3 THEN 'api:woo-bill' ELSE 'staff' END) ||
            CASE WHEN i=2 THEN '{"_crm":"CRM-765","cdNo":"CD-777","delivery_no":"TRACK-999"}'::jsonb
                 WHEN i=3 THEN '{"woo_bill_number":"200029"}'::jsonb
                 WHEN i=4 THEN '{"woo_mobile_staff_id":"mobile"}'::jsonb ELSE '{}'::jsonb END
          FROM generate_series(1,9) i;
        INSERT INTO payment_collection(id,amount,raw_amount,currency_code,captured_amount,refunded_amount,status)
          SELECT 'pc_'||i,CASE WHEN i=7 THEN 150 ELSE 100 END,'{}','usd',
            CASE WHEN i>7 THEN 0 WHEN i=7 THEN 150 ELSE 100 END,0,CASE WHEN i>7 THEN 'not_paid' ELSE 'completed' END
          FROM generate_series(1,9) i;
        INSERT INTO order_payment_collection(id,order_id,payment_collection_id)
          SELECT 'opc_'||i,'ord_'||i,'pc_'||i FROM generate_series(1,9) i;
        INSERT INTO order_summary(id,order_id,totals) VALUES
          ('sum1','ord_1','{"current_order_total":100,"original_order_total":100,"credit_line_total":0,"refunded_total":0}');
        INSERT INTO d4u_content_record(id,key,payload)
          SELECT 'inv_'||i,'invoice:'||(200026+i),jsonb_build_object('order_id','ord_'||i,'display_id',200026+i,
            'created_by',CASE i WHEN 2 THEN 'api:woocommerce-compat' WHEN 3 THEN 'api:woo-bill' ELSE 'staff' END,
            'amount',amount,'currency_code','usd','payment_collection_id',id,'token',repeat('a',64),
            'email','recipient'||i||'@example.test','note','Note for bill '||i,'items',
            jsonb_build_array(jsonb_build_object('title','Band '||i,'unit_price',amount,'quantity',1)))
          FROM generate_series(1,9) i JOIN payment_collection ON id='pc_'||i;
        INSERT INTO payment_session(id,payment_collection_id,amount,raw_amount,currency_code,provider_id,status)
          SELECT 'ps_'||i,id,amount,'{}','usd',CASE WHEN i=5 THEN 'pp_oceanpayment_oceanpayment' ELSE 'pp_paypal_paypal' END,
            'captured' FROM generate_series(1,7) i JOIN payment_collection ON id='pc_'||i;
        INSERT INTO payment(id,payment_collection_id,payment_session_id,amount,raw_amount,currency_code,provider_id,data,captured_at)
          SELECT 'p_'||i,payment_collection_id,id,amount,'{}','usd',provider_id,
            CASE WHEN i=5 THEN '{"ocean_payment_id":"OCEAN555"}'::jsonb ELSE jsonb_build_object('capture_id','PAY'||i,
              'binding',jsonb_build_object('order_id','PPORDER'||i,'secret','NEVER-SEARCH')) END,
            (${today})+i*interval '1 minute' FROM generate_series(1,7) i JOIN payment_session ON id='ps_'||i;
        INSERT INTO capture(id,payment_id,amount,raw_amount,created_at)
          SELECT 'cap_'||i,id,CASE WHEN i=1 THEN 60 ELSE amount END,'{}',captured_at
            FROM generate_series(1,6) i JOIN payment ON id='p_'||i;
        INSERT INTO capture(id,payment_id,amount,raw_amount,created_at) VALUES ('part','p_1',40,'{}',(${today})-interval '1 day');
        INSERT INTO d4u_payment_contact(business_env,session_id,collection_id,target_type,target_id,provider_id,payment_version,contact_json)
          VALUES ('test','ps_1','pc_1','invoice','ord_1','pp_paypal_paypal','0',
            '{"email":"payer@example.test","owner_email":"owner@example.test","currency_code":"usd","amount":"100.00",
              "billing_address":{"address_1":"Billing St","city":"LA","country_code":"us","first_name":"Pat","phone":"555-0101"},
              "shipping_address":{"address_1":"Shipping St","city":"LA","country_code":"us"}}');
        INSERT INTO d4u_content_record(id,key,payload) VALUES
          ('receipt','ocean-receipt:ps_5','{"order_number":"ps_5","payment_id":"OCEAN555","payment_authType":"2",
            "payment_status":"1","card_number":"4111111111111111","payment_risk":"Low","signature":"NEVER-SEARCH"}'),
          ('notification','invoice-mail:1','{"order_id":"ord_1","recipient":"recipient1@example.test","state":"sent"}');
      `)
      expect((await list()).summary.today_paid_gross_cents).toBe(75000)
      expect((await api.get(root+'/'+native+'/200029',admin)).status).toBe(200)
      const center = await readOrderCenter(db,{customerId:null,kinds:['invoice'],finance:false},parseOrderQuery({}),'ord_1')
      expect('order' in center && center.order).toMatchObject({payment_status:'settled',risk_status:'clear'})
      await db.query(`
        CREATE TABLE d4u_woo_payment_link(order_number int PRIMARY KEY,amount numeric,paypal_order text,created_at timestamptz,token text,deferred_id text,deferred_ref text);
        INSERT INTO d4u_woo_payment_link SELECT i+189759,CASE WHEN i=15 THEN 209 ELSE 150 END,'WOO-PP-'||i,
          '2020-01-01','NEVER-SEARCH' FROM generate_series(1,17) i;
        INSERT INTO d4u_woo_payment_link VALUES (200029,100,null,now(),null);
        UPDATE d4u_woo_payment_link SET deferred_id='OCEAN-OLD',deferred_ref='OCEAN-ORDER' WHERE order_number=189775;
      `)
      expect((await list()).total).toBe(9)
      await db.query(`
        CREATE TABLE d4u_woo_receipt(order_number int,method text,transaction_id text,state text,amount numeric,
          created_at timestamptz,seen_at timestamptz DEFAULT now(),PRIMARY KEY(method,transaction_id,state));
        INSERT INTO d4u_woo_receipt(order_number,method,transaction_id,state,amount,created_at)
          SELECT i+189759,'ppcp-gateway','WCAP-'||(100+i),'captured',CASE WHEN i=15 THEN 209 ELSE 150 END,
            (${today})+(i+10)*interval '1 minute' FROM generate_series(1,15) i;
        INSERT INTO d4u_content_record(id,key,payload)
          SELECT 'woo'||i,'order:'||(189759+i),jsonb_build_object('type','shop_order','id',189759+i,'currency','USD',
            'status',CASE WHEN i=16 THEN 'wc-pending' ELSE 'wc-processing' END,'total_amount',CASE WHEN i=15 THEN 209 ELSE 150 END,
            'transaction_id','WCAP-'||(100+i),'payment_date',CASE WHEN i<>16 THEN '2021-04-03T14:15:16Z' END,
            'billing_email','woo'||i||'@example.test','order_key','NEVER-SEARCH','date_created_gmt','2020-01-01 00:00:00',
            'addresses',jsonb_build_array(jsonb_build_object('address_type','billing','first_name','Buyer'||(100+i),'address_1','First St'),
              jsonb_build_object('address_type','shipping','address_1','Second St')),
            'items','[{"type":"line_item","name":"Ring","metadata":{"_qty":"2","_line_total":"150.00"}}]'::jsonb)
          FROM generate_series(1,17) i;
        CREATE FUNCTION d4u_invoice_actor_name(text) RETURNS text LANGUAGE SQL AS $$ SELECT 'Operator'::text $$;
        INSERT INTO d4u_invoice_audit(invoice_number,actor,source,operation,before_value,after_value)
          SELECT '200027','staff','invoice','UPDATE','{"email":"old","token":"NEVER-SEARCH"}','{"email":"new"}'
          FROM generate_series(1,51);
      `)
      const initial = await list()
      expect(initial.visible_sources).toEqual([native,legacy,'self_serve_deposit','standard_checkout'])
      expect(initial.summary).toMatchObject({today_paid_count:22,today_paid_gross_cents:305900,
        today_by_source:{medusa_invoice:{count:7,gross_cents:75000},woo_legacy:{count:15,gross_cents:230900}}})
      expect(initial.total).toBe(26)
      expect(initial.items.slice(0,22).map(i=>i.payment_status)).toEqual(Array(22).fill('paid'))
      expect(initial.items.slice(0,22).every((item,i)=>!i || initial.items[i-1].paid_at!>item.paid_at!)).toBe(true)
      expect(initial.items[0].transaction_id).toBe('WCAP-115')
      expect(initial.items.find(i=>i.display_number==='200033')?.time_basis).toBe('payment_captured_at')
      expect(initial.items.find(i=>i.display_number==='200029')?.origin).toBe('woo_migrated')
      expect(initial.items.find(i=>i.display_number==='200030')?.origin).toBe('woo_mobile')
      expect(initial.items.find(i=>i.display_number==='200028')?.origin).toBe('crm')
      const filtered = await list({date_preset:'today_shanghai',limit:2,offset:30})
      expect(filtered.items).toEqual([])
      expect(filtered.summary).toMatchObject({filtered_count:22,filtered_paid_count:22,filtered_paid_gross_cents:305900})
      expect((await list({source:legacy,limit:1})).summary.today_paid_count).toBe(22)
      expect((await list({paid_from:initial.summary.shanghai_date,paid_to:initial.summary.shanghai_date})).total).toBe(22)
      expect((await list({},invoices)).visible_sources).toEqual([native,'self_serve_deposit'])
      expect((await list({},invoices)).summary.today_paid_count).toBe(7)
      expect((await list({},orders)).visible_sources).toEqual([legacy,'standard_checkout'])
      expect((await list({},orders)).summary.today_paid_count).toBe(15)
      expect((await list({},both)).summary).toEqual(initial.summary)
      for (let i=1;i<=15;i++) {
        const number = String(i+189759)
        for (const q of ['WCAP-'+(100+i),'#'+number,number,'woo'+i+'@example.test','Buyer'+(100+i)]) {
          expect((await list({q})).items.map(r=>r.display_number)).toContain(number)
        }
      }
      for (const q of ['#200027','INV-200027','ord_1','payer@example.test','recipient1@example.test','555-0101','Band 1',
        'Note for bill 1','PPORDER1','5550101','OCEAN-ORDER','OCEAN-OLD','CRM-765','CD-777','TRACK-999','OCEAN555','WOO-PP-1']) expect((await list({q})).total).toBeGreaterThan(0)
      expect((await list({q:'NEVER-SEARCH'})).total).toBe(0)
      expect((await list({q:'%'})).total).toBe(0)
      const first = initial.items.find(r=>r.display_number==='189760')!
      const url = root+'/'+legacy+'/'+first.ref
      const aUrl = root+'/'+native+'/200027'
      expect((await api.get(url,invoices)).status).toBe(403)
      expect((await api.get(aUrl,orders)).status).toBe(403)
      const a = (await api.get(aUrl,admin)).data
      expect(a).toMatchObject({risk_status:'clear',time_basis:'capture_settled_at',creator_name:'Operator',
        payer_email:'payer@example.test',recipient_email:'recipient1@example.test',payment_url:null,
        billing_address:{address_1:'Billing St'},shipping_address:{address_1:'Shipping St'}})
      expect(a.notifications).toHaveLength(1)
      expect(a.captures).toHaveLength(2)
      expect(a.audit_history).toHaveLength(50)
      expect(a.audit_history[0]).toMatchObject({before_value:{email:'old'},after_value:{email:'new'}})
      const next = (await api.get(aUrl+'?audit_before='+a.audit_next_cursor,admin)).data
      expect(next.audit_history).toHaveLength(1)
      expect(next.audit_next_cursor).toBe(null)
      const ocean = (await api.get(root+'/'+native+'/200031',admin)).data
      expect(ocean.ocean_verified_receipt).toMatchObject({card_last_four:'1111',payment_authType:'2',risk:'Low'})
      const unpaid = (await api.get(root+'/'+native+'/200035',admin)).data
      expect(unpaid.payment_url).toBe('https://localhost'+invoicePayPath({display_id:200035,token:'a'.repeat(64)}))
      expect(unpaid.capabilities.can_edit_contact).toBe(true)
      // Non-monetary attempts stay in the timeline without replacing a historical
      // settlement or splitting a cross-gateway retry into two bills.
      await db.query(`
        INSERT INTO d4u_woo_receipt(order_number,method,transaction_id,state,amount,created_at) VALUES
          (189776,'oceanpayment','LATE-DECLINE','declined',50,now()),
          (189776,'oceanpayment','LATE-PENDING','pending',50,now()),
          (189761,'oceanpayment','BEFORE-PAYPAL','declined',150,(${today})-interval '1 day')`)
      const attempts = await list()
      expect(attempts.summary).toEqual(initial.summary)
      expect(attempts.items.find(i=>i.display_number==='189776')).toMatchObject({
        ref:'189776',payment_status:'paid',paid_at:'2021-04-03T14:15:16.000Z',time_basis:'legacy_payment_date',
        transaction_id:'WCAP-117',gross_cents:15000,captured_cents:15000,risk_status:'clear',
      })
      expect((await list({q:'BEFORE-PAYPAL'})).items.map(i=>i.transaction_id)).toEqual(['WCAP-102'])
      const retry = await api.get(root+'/'+legacy+'/189761',admin)
      expect(retry.status).toBe(200)
      expect(retry.data).toMatchObject({payment_status:'paid',transaction_id:'WCAP-102',gateway:'ppcp-gateway',
        receipt_events:[{state:'declined',transaction_id:'BEFORE-PAYPAL'},{state:'captured',transaction_id:'WCAP-102'}]})
      expect((await api.get(root+'/'+legacy+'/189776',admin)).data.receipt_events).toHaveLength(2)
      await db.query(`INSERT INTO d4u_woo_receipt(order_number,method,transaction_id,state,amount,created_at) VALUES
        (189775,'oceanpayment','HOLD','pending',150,now()),
        (111112,'ppcp-gateway','REJECT-1','declined',80,now()),
        (111112,'ppcp-gateway','REJECT-2','declined',80,now())`)
      expect((await list({q:'189775'})).items).toMatchObject([{payment_status:'on_hold',captured_cents:0,paid_at:null}])
      expect((await list({q:'111112'})).items).toMatchObject([{payment_status:'failed',captured_cents:0,paid_at:null}])
      await db.query(`UPDATE d4u_woo_receipt SET seen_at=now()+interval '5 days';
        INSERT INTO d4u_woo_receipt(order_number,method,transaction_id,state,amount,created_at)
          SELECT 189760,'ppcp-gateway','WCAP-101',s,150,now() FROM unnest(ARRAY['pending','declined','refunded']) AS s;
        INSERT INTO refund(id,payment_id,amount,raw_amount,status) VALUES ('r1','p_1',20,'{}','succeeded');
        UPDATE payment_collection SET refunded_amount=20 WHERE id='pc_1'`)
      const b = (await api.get(url,admin)).data
      expect(b).toMatchObject({paid_at:first.paid_at,payment_status:'refunded',gross_cents:15000,refunded_cents:15000,
        payment_url:null,time_basis:'receipt_received_at',billing_address:{address_1:'First St'},shipping_address:{address_1:'Second St'},
        capabilities:{can_edit_contact:false,can_void:false,can_resend:false,can_manage_payment_limit:false}})
      expect(b.receipt_events).toHaveLength(4)
      expect(b.items[0]).toMatchObject({quantity:2,unit_price_cents:7500})
      expect(JSON.stringify([initial,a,b,ocean,unpaid])).not.toMatch(/NEVER-SEARCH|4111111111111111|a{64}/)
      const refund = await list({status:'partially_refunded'})
      expect(refund.items[0]).toMatchObject({paid_at:a.paid_at,gross_cents:10000,net_cents:8000})
      expect(refund.summary).toMatchObject({today_paid_gross_cents:305900,filtered_refunded_cents:2000})
      const items = [{source:native,ref:'200027'},{source:legacy,ref:first.ref}]
      for (const actor of [orders,invoices,neither]) expect((await api.post(root+'/pdf',{items},actor)).status).toBe(403)
      expect((await api.post(root+'/pdf',{items:Array(21).fill(items[0])},admin)).status).toBe(400)
      const pdf = await api.post(root+'/pdf',{items},{...admin,responseType:'arraybuffer'})
      expect(pdf.status).toBe(200)
      expect(Buffer.from(pdf.data).subarray(0,5).toString()).toBe('%PDF-')
      // Matching by explicit order ID even when numbers differ. A naked collision
      // is an independent bill. A second real capture must survive without a link.
      await db.query(`UPDATE d4u_content_record SET payload=payload||'{"medusa_invoice_id":"ord_8"}' WHERE key='order:189761';
        INSERT INTO d4u_woo_payment_link VALUES (200027,100,null,now(),null);
        INSERT INTO d4u_woo_receipt(order_number,method,transaction_id,state,amount,created_at)
          VALUES (200029,'ppcp-gateway','DUAL','captured',100,now()),(111111,'ppcp-gateway','ORPHAN','captured',88,now())`)
      expect((await list({q:'200027'})).items.filter(r=>r.display_number==='200027')).toHaveLength(2)
      const migrated = (await list({q:'ord_8'})).items
      expect(migrated).toHaveLength(1)
      expect(migrated[0]).toMatchObject({source:legacy,medusa_order_id:'ord_8',origin:'woo_migrated'})
      const dual = (await list({q:'200029'})).items
      expect(dual).toHaveLength(2)
      for (const row of dual) expect(row.risk_reasons).toContain('DUAL_PATH_CAPTURE')
      expect((await list({q:'ORPHAN'})).items[0]).toMatchObject({gross_cents:8800,payment_status:'paid'})
      await db.query(`UPDATE capture SET amount=40 WHERE id='cap_3';
        UPDATE payment_collection SET captured_amount=40 WHERE id='pc_3'`)
      const partial = await list({q:'200029'})
      expect(partial.summary).toMatchObject({filtered_count:2,filtered_review_count:2,filtered_paid_count:1,filtered_paid_gross_cents:10000})
      expect(partial.items).toMatchObject([
        {source:legacy,payment_status:'paid',captured_cents:10000,risk_status:'review'},
        {source:native,payment_status:'pending_review',paid_at:null,captured_cents:4000,risk_status:'review'},
      ])
      for (const row of partial.items) expect(row.risk_reasons).toContain('DUAL_PATH_CAPTURE')
      expect((await api.get(root+'/'+native+'/200029',admin)).data.risk_reasons).toContain('DUAL_PATH_CAPTURE')
      await db.query(`UPDATE capture SET amount=100 WHERE id='cap_3';
        UPDATE payment_collection SET captured_amount=100 WHERE id='pc_3';
        UPDATE d4u_woo_receipt SET transaction_id='PAY3' WHERE transaction_id='DUAL';
        INSERT INTO d4u_content_record(id,key,payload) VALUES('missing','order:200029','{"legacy_receipt_review":true}')`)
      expect((await list({q:'200029'})).items).toHaveLength(1)
      await db.query(`
        INSERT INTO d4u_woo_receipt(order_number,method,transaction_id,state,amount,created_at) VALUES
          (110000,'ppcp-gateway','EDGE0','captured',1,(${today})),
          (110000,'ppcp-gateway','EDGE1','captured',2,(${today})+interval '24 hours'),
          (110001,'ppcp-gateway','MISSING-TIME','captured',25,null),
          (110002,'ppcp-gateway','FALLBACK','captured',32,null);
        INSERT INTO d4u_content_record(id,key,payload) VALUES
          ('fallback','order:110002','{"payment_date":"2022-01-02 03:04:05","transaction_id":"FALLBACK"}'),
          ('mismatch','order:110001','{"payment_date":"2022-01-02 03:04:05","transaction_id":"ANOTHER"}');
        INSERT INTO d4u_payment_gateway_evidence
          (business_env,gateway_family,psp_transaction_id,target_type,target_ref,session_id,amount_minor,currency_code,allocation_status)
          VALUES ('test','paypal','UNALLOCATED','invoice','ord_2','retired',10000,'usd','unallocated_extra_capture');
        UPDATE d4u_payment_contact SET contact_json=contact_json||'{"owner_email":"wrong@example.test"}' WHERE session_id='ps_1'`)
      const edges = await list({q:'110000'})
      expect(edges.total).toBe(2)
      expect(new Set(edges.items.map(i=>i.bill_key)).size).toBe(2)
      expect((await list({q:'110000',date_preset:'today_shanghai'})).items.map(r=>r.transaction_id)).toEqual(['EDGE0'])
      expect((await list({q:'MISSING-TIME'})).items[0]).toMatchObject({paid_at:null,time_basis:'missing_review',risk_status:'review'})
      expect((await list({q:'FALLBACK'})).items[0]).toMatchObject({paid_at:'2022-01-02T03:04:05.000Z',time_basis:'legacy_payment_date'})
      expect((await list({q:'ord_2'})).items[0].risk_reasons).toContain('UNALLOCATED_EXTRA_CAPTURE')
      expect((await list({q:'ord_1'})).items[0]).toMatchObject({payer_email:null,risk_status:'review'})
      expect((await list({q:'payer@example.test'})).total).toBe(0)
      expect((await db.query('SELECT count(*)::int AS n FROM d4u_notification_review')).rows[0].n).toBe(0)
      const beforeDeposits = (await list()).summary
      const custom = await staff(['custom-orders'])
      const source = 'self_serve_deposit'
      await db.query(`
        INSERT INTO customer(id,email,first_name,last_name,phone)
          VALUES('buyer','jewel@example.test','Jane','Diamond','+1 415-555-0799');
        INSERT INTO d4u_custom_order(id,order_no,customer_id,customer_email,title,product_id,variant_id,sku,
          product_classification,product_total_cents,threshold_policy_code,threshold_policy_snapshot_json,
          spec_json,staff_id,status,source)
          SELECT 'co_'||i,'CO_deposit-'||i,'buyer','jewel@example.test','Opal ring','p','v','SHIPPING',
            'physical_jewelry',90000,'policy','{}',
            '{"product_sku":"OPAL-SKU","product_title":"Ice opal","notes":"Use white gold","private":"NEVER-SEARCH"}',
            'system',CASE WHEN i=3 THEN 'draft' ELSE 'active' END,
            CASE WHEN i=4 THEN 'admin_workbench' ELSE 'storefront_self_serve' END FROM generate_series(1,4) i;
        INSERT INTO d4u_custom_payment_tranche(id,custom_order_id,idempotency_key,amount_cents,currency_code,provider,
          payment_method,status,paid_at,actor_type,actor_id,metadata_json)
          SELECT 't'||i,'co_'||n,'k'||i,amt,'usd','paypal_ppcp','card',state,(${today})+mins*interval '1 minute','card','test','{}'
          FROM (VALUES(1,1,12500,'captured',9),(2,1,22000,'captured',19),(3,2,2500,'captured',-1),
            (4,4,15500,'captured',6),(5,1,900,'failed',1)) v(i,n,amt,state,mins);
        INSERT INTO d4u_custom_refund(id,refund_no,custom_order_id,tranche_id,idempotency_key,amount_cents,raw_amount_cents,
          currency_code,provider,provider_family,status,reason,actor_staff_id,metadata_json)
          SELECT 'r'||i,'R'||i,'co_'||n,'t'||t,'key'||i,amt,'{}','usd','paypal_ppcp','paypal',state,'test','staff','{}'
          FROM (VALUES(1,1,1,300,'succeeded'),(2,1,1,500,'succeeded'),(3,1,1,900,'pending'),
            (4,1,2,1000,'succeeded'),(5,2,3,2500,'succeeded'),(6,1,1,200,'failed')) v(i,n,t,amt,state);
      `)
      const all = await list()
      const position = all.items.findIndex(row=>row.source===source)
      expect(all.items.slice(position-1,position+2).map(row=>row.source)).toEqual([legacy,source,native])
      expect((await list({limit:1,offset:position})).items).toEqual([all.items[position]])
      const scoped = await list({},custom)
      expect(scoped.visible_sources).toEqual([source])
      expect(scoped.summary).toMatchObject({today_paid_count:1,today_paid_gross_cents:12500,
        today_by_source:{self_serve_deposit:{count:1,gross_cents:12500}},filtered_paid_count:2,filtered_refunded_cents:3300})
      expect(all.summary.today_paid_gross_cents).toBe(beforeDeposits.today_paid_gross_cents+12500)
      expect(all.summary.today_paid_count).toBe(beforeDeposits.today_paid_count+1)
      expect((await list({source},orders)).total).toBe(0)
      expect((await list({source:'woo_receipt'})).total).toBe((await list({source:legacy})).total)
      expect((await list({source,sort:'number_desc'})).items.map(x=>x.ref)).toEqual(['co_2','co_1'])
      expect((await list({source,status:'refunded'})).items).toMatchObject([{ref:'co_2',net_cents:0}])
      expect((await list({source,status:'partially_refunded',date_preset:'today_shanghai'})).items).toMatchObject([
        {ref:'co_1',gross_cents:12500,captured_cents:12500,refunded_cents:800,net_cents:11700,pdf_available:false,
          capabilities:{can_export_pdf:false,can_void:false,can_edit_contact:false},self_serve_deposit:{reference_product_sku:'OPAL-SKU'}}])
      for (const q of ['CO_deposit-1','jewel@example.test','Jane Diamond','4155550799','Ice opal','OPAL-SKU'])
        expect((await list({source,q,date_preset:'today_shanghai'},invoices)).total).toBe(1)
      expect((await list({source,q:'NEVER-SEARCH'})).total).toBe(0)
      for (const actor of [admin,custom,invoices]) {
        for (const suffix of ['/self_serve_deposit/co_1','/co_1','/self_serve_deposit%3Aco_1']) {
          const detail = await api.get(root+suffix,actor)
          expect(detail.status).toBe(200)
          expect(detail.data).toMatchObject({pdf_available:false,note:'Use white gold',customer_name:'Jane Diamond',
            self_serve_deposit:{customer_phone:'+1 415-555-0799',payment_method_label:'PayPal'}})
          expect(JSON.stringify(detail.data)).not.toContain('NEVER-SEARCH')
        }
        const response = await api.post(root+'/pdf',{items:[{source,ref:'co_1'}]},actor)
        expect([response.status,response.data.code]).toEqual([400,'PDF_NOT_AVAILABLE_FOR_SELF_SERVE_DEPOSIT'])
      }
      expect((await api.get(root+'/self_serve_deposit/co_1',orders)).status).toBe(403)
      for (const actor of [invoices,orders]) {
        for (const path of ['payment-cards','payment-cards/card/cancel','custom-orders/co_1/advance-stage',
          'custom-orders/co_1/quote-revisions','custom-orders/co_1/refunds','order-center/orders/id/actions'])
          expect((await api.post('/admin/'+path,{},actor)).status).toBe(403)
        expect((await api.patch('/admin/custom-orders/co_1',{},actor)).status).toBe(403)
      }
      // No projection required for visibility. Even a checkout with multiple
      // captures must contribute one row and never grant invoice actions.
      await db.query(`INSERT INTO "order"(id,display_id,email,currency_code,status)
        VALUES ('checkout',234567,'shopper@example.test','usd','pending');
        INSERT INTO payment_collection(id,amount,raw_amount,currency_code,captured_amount,status)
          VALUES ('shop_pc',120,'{}','usd',120,'completed');
        INSERT INTO order_payment_collection(id,order_id,payment_collection_id) VALUES ('shop_op','checkout','shop_pc');
        INSERT INTO payment_session(id,payment_collection_id,amount,raw_amount,currency_code,provider_id,status)
          VALUES ('shop_session','shop_pc',120,'{}','usd','pp_paypal_paypal','captured');
        INSERT INTO payment(id,payment_collection_id,payment_session_id,amount,raw_amount,currency_code,provider_id,data,captured_at)
          VALUES ('shop_p','shop_pc','shop_session',120,'{}','usd','pp_paypal_paypal','{"capture_id":"SHOP-CAP"}',now());
        INSERT INTO capture(id,payment_id,amount,raw_amount) VALUES ('shop_c1','shop_p',60,'{}'),('shop_c2','shop_p',60,'{}')`)
      const shop=await list({source:'standard_checkout',q:'SHOP-CAP'},orders)
      expect(shop.total).toBe(1)
      expect(shop.summary.filtered_paid_gross_cents).toBe(12000)
      expect(shop.items[0]).toMatchObject({display_number:'234567',net_cents:12000,claimable_cents:'0',
        capabilities:{can_void:false,can_copy_payment_url:false}})
      const shopUrl=root+'/standard_checkout/234567'
      expect((await api.get(shopUrl,invoices)).status).toBe(403)
      expect((await api.get(shopUrl,orders)).data.captures).toHaveLength(2)
      expect((await list({source:'standard_checkout'})).total).toBe(1)
      const products=scope.resolve(Modules.PRODUCT)
      const generic=await ensureGenericCustomProduct(products)
      expect(await ensureGenericCustomProduct(products)).toEqual(generic)
      const anchors=await products.listProducts({handle:genericHandle},{relations:['variants']})
      expect(anchors).toHaveLength(1)
      expect(anchors[0]).toMatchObject({status:'draft',metadata:{internal_only:true,d4u_generic_custom_product:true}})
      expect(anchors[0].variants).toHaveLength(1)
      expect((await api.post('/admin/products/'+generic.product_id,{status:'published'},admin)).status).toBe(400)
      expect((await products.retrieveProduct(generic.product_id)).status).toBe('draft')
      const channel=await scope.resolve(Modules.SALES_CHANNEL).createSalesChannels({name:'Test store'})
      const region=await scope.resolve(Modules.REGION).createRegions({name:'Test region',currency_code:'usd'})
      await db.query(`INSERT INTO d4u_content_record(id,key,payload) VALUES ('store','store',$1)`,
        [{region_id:region.id,sales_channel_id:channel.id}])
      await db.query(`INSERT INTO d4u_customer_profile(customer_no) VALUES ('CUS51');
        INSERT INTO d4u_order(id,order_no,customer_no,origin,status,title)
          VALUES ('target','CD26DEC5001','CUS51','website_admin','active','Ring'),
            ('cancelled','CD26DEC5002','CUS51','website_admin','cancelled','Ring')`)
      const create=(target_order_id?:string|null,key=randomUUID())=>api.post('/admin/invoices',
        {target_order_id,items:[{title:'Deposit',quantity:1,unit_price:10}]},
        {...admin,headers:{...admin.headers,'idempotency-key':key}})
      for (const bad of ['missing','cancelled']) expect((await create(bad)).status).toBe(400)
      const key=randomUUID()
      const created=await create('target',key)
      expect(created.status).toBe(201)
      expect(created.data.invoice.target_order_id).toBe('target')
      expect((await create(null,key)).status).toBe(400)
      const number=created.data.invoice.display_id
      expect((await api.get('/admin/invoices/'+number,admin)).data.invoice.target_order_id).toBe('target')
      expect((await api.get(root+'/'+native+'/'+number,admin)).data.target_order_id).toBe('target')
      expect((await create('')).data.invoice.target_order_id).toBeNull()
      // A same-number but unrelated Woo snapshot cannot be unpacked by
      // jsonb_to_record. Neither an empty candidate set nor a targeted lookup
      // may expand it. The two verified migration paths must still apply.
      await db.query(`INSERT INTO d4u_content_record(id,key,payload) VALUES('unrelated','order:200027','[]')`)
      expect((await api.get(aUrl,admin)).status).toBe(200)
      expect((await api.get(root+'/'+native+'/200029',admin)).data.legacy_receipt_review).toBe(true)
      expect((await api.get(root+'/'+native+'/200034',admin)).status).toBe(404)
      expect((await api.get(root+'/'+native+'/200034',invoices)).status).toBe(200)
      const nativePdf = await api.post(root+'/pdf',{items:[items[0],{source:native,ref:'200029'}]},{...admin,responseType:'arraybuffer'})
      expect(nativePdf.status).toBe(200)
      expect(Buffer.from(nativePdf.data).subarray(0,5).toString()).toBe('%PDF-')
      expect((await api.post(root+'/pdf',{items},{...admin,responseType:'arraybuffer'})).status).toBe(200)
      expect((await api.post(root+'/pdf',{items:[{source:native,ref:'200034'}]},admin)).status).toBe(404)
    })
  },
})
