import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { createHash, randomUUID } from 'node:crypto'
import { sign } from 'jsonwebtoken'
import { Modules } from '@medusajs/framework/utils'
import { capturePaymentWorkflow, createOrderPaymentCollectionWorkflow, createOrderWorkflow,
  refundPaymentWorkflow } from '@medusajs/medusa/core-flows'
import { SERVER_TRACKING_EVENTS } from '../../src/shared/contracts'
import { database } from '../../src/modules/payment-shared/security'
import { runD4uMigrations } from '../../src/lib/d4u-migrations'
import { freezePaymentContact, receiptContact } from '../../src/modules/payment-shared/payment-contact'
import { dispatcher } from '../../src/lib/tracking/dispatcher'
import { invoiceOrderSnapshot } from '../../src/lib/invoices'
import { workerReaders } from '../../src/lib/tracking/worker-readers'
import { setTimeout as wait } from 'node:timers/promises'

jest.setTimeout(60000)
const env: Record<string,string> = {ANALYTICS_ZERNIO_MODE:'dry_run',ANALYTICS_ZERNIO_ENABLED:'false',
  ANALYTICS_GA4_MP_ENABLED:'true',ANALYTICS_GA4_MP_MODE:'dry_run',
  ANALYTICS_GA4_MEASUREMENT_ID:'G-TEST402',ANALYTICS_GA4_API_SECRET:'ga-private-fixture',
  ANALYTICS_STORE_OUTBOX_EVENTS:'lead,payment_card_viewed',PAID_NOTIFICATIONS_ENABLED:'false',STAFF_ACCESS_ENABLED:'true'}
medusaIntegrationTestRunner({
  env,
  testSuite:({api,getContainer,dbConfig})=>{
    env.DATABASE_URL = dbConfig.clientUrl
    afterEach(async ()=>{ await database(dbConfig.clientUrl).end() })
    it('guards the HTTP routes and projects real Medusa captures and refunds into the migrated tracking tables',async ()=>{
      const scope = getContainer()
      const db = database(dbConfig.clientUrl)
      await runD4uMigrations(db)
      const key = await scope.resolve(Modules.API_KEY).createApiKeys({title:'Tracking',type:'publishable',created_by:'test'})
      const options = {headers:{'x-publishable-api-key':key.token},validateStatus:()=>true}
      const body = {event_id:'web_click',event_name:'lead',source:'web'}
      for (const event_name of SERVER_TRACKING_EVENTS) {
        const response = await api.post('/store/tracking/events',{...body,event_name},options)
        expect(response.status).toEqual(400)
        expect(response.data.code).toEqual('INVALID_TRACKING_INPUT')
      }
      expect((await api.post('/store/tracking/events',body,options)).data).toEqual({event_id:body.event_id,queued:true})
      const cardNo = 'PC-20261215-ABCD'
      await db.query(`INSERT INTO d4u_custom_payment_card
        (id,card_no,access_token,customer_id,customer_email,currency_code,total_amount_cents,raw_total_amount_cents,
          ocean_over_limit,items_json,created_by_staff_id)
        VALUES ('cc_private',$1,'private-token','cus_test','buyer@example.test','usd',100,'{}',false,'[]','staff')`,[cardNo])
      const views = [
        {event_id:'legacy',metadata:{payment_card_id:cardNo}},
        {event_id:'explicit',metadata:{payment_card_no:cardNo}},
        {event_id:'absent',metadata:{payment_card_id:'PC-20261215-NONE'}},
      ]
      for (const view of views) {
        const response = await api.post('/store/tracking/events',{...body,...view,event_name:'payment_card_viewed'},options)
        expect(response.status).toBe(202)
        expect(response.data).toEqual({event_id:view.event_id,queued:true})
        const {rows:[row]} = await db.query('SELECT payload_json FROM d4u_tracking_outbox_event WHERE event_id=$1',[view.event_id])
        expect(row.payload_json.metadata).toEqual(view.event_id==='absent' ? view.metadata :
          {payment_card_id:'cc_private',payment_card_no:cardNo})
        expect(JSON.stringify(row)).not.toContain('private-token')
      }
      // Both endpoints share the same IP budget. Rejected events count too.
      for (let used=SERVER_TRACKING_EVENTS.length+1+views.length;used<60;used++) {
        expect((await api.post('/store/tracking/events',{...body,event_name:'page_view'},options)).status).toBe(202)
      }
      for (const endpoint of ['attribution','events']) {
        const limited = await api.post('/store/tracking/'+endpoint,endpoint==='events' ? body : {anonymous_id:'blocked'},options)
        expect(limited.status).toBe(429)
        expect(limited.data.code).toBe('RATE_LIMITED')
        expect(limited.data.retry_after_seconds).toBeGreaterThan(0)
        expect(limited.headers['retry-after']).toBe(String(limited.data.retry_after_seconds))
      }
      expect((await db.query('SELECT id FROM d4u_attribution_record WHERE entity_id=$1',['blocked'])).rows).toHaveLength(0)
      for (const path of ['overview','events','attributions','events/example'])
        expect([401,403]).toContain((await api.get('/admin/tracking/'+path,options)).status)
      for (const path of ['dispatch','events/example/replay'])
        expect([401,403]).toContain((await api.post('/admin/tracking/'+path,{},options)).status)
      const userAccount = await scope.resolve(Modules.USER).createUsers({email:'tracking@example.test'})
      await db.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)',
        [randomUUID(),'staff:'+userAccount.id,{enabled:true,super_admin:false,pages:['tracking']}])
      const token = sign({actor_id:userAccount.id,actor_type:'user',auth_identity_id:randomUUID()},
        scope.resolve('configModule').projectConfig.http.jwtSecret!)
      const overview = await api.get('/admin/tracking/overview',{headers:{authorization:'Bearer '+token}})
      expect(overview.data).toMatchObject({mode:'dry_run',enabled_adapters:['ga4_mp'],counts:{pending:4},
        success_rate_24h:null,adapter_cards:[
          {key:'zernio',status:'dry_run',enabled:false},
          {key:'ga4_mp',status:'dry_run',measurement_id:'G-TEST402',supported_events:['purchase','sign_up','refund','contact','generate_lead'],missing_env:[]},
          {key:'meta_capi',status:'delegated',delegated_to:'zernio'},
        ]})
      expect(JSON.stringify(overview.data)).not.toContain('ga-private-fixture')
      const channel = await scope.resolve(Modules.SALES_CHANNEL).createSalesChannels({name:'Tracking channel'})
      const region = await scope.resolve(Modules.REGION).createRegions({name:'Tracking region',currency_code:'usd'})
      const {result:order} = await createOrderWorkflow(scope).run({input:{region_id:region.id,sales_channel_id:channel.id,
        status:'pending',currency_code:'usd',items:[{title:'Ring',quantity:2,unit_price:10.25,requires_shipping:false}]}})
      const {result:[collection]} = await createOrderPaymentCollectionWorkflow(scope).run({input:{order_id:order.id,amount:20.5}})
      const payments = scope.resolve(Modules.PAYMENT)
      const session = await payments.createPaymentSession(collection.id,{amount:20.5,currency_code:'usd',
        provider_id:'pp_system_default',data:{}})
      const payment = await payments.authorizePaymentSession(session.id,{})
      if (!payment) throw new Error('Local payment authorization failed')
      await capturePaymentWorkflow(scope).run({input:{payment_id:payment.id,amount:20.5}})
      async function waitForEvent(name: string, orderId = order.id) {
        for (let attempt=0;attempt<50;attempt++) {
          const {rows} = await db.query('SELECT event_id FROM d4u_tracking_outbox_event WHERE event_name=$1 AND entity_id=$2',[name,orderId])
          if (rows.length) return
          await wait(50)
        }
        throw new Error('Missing subscriber event '+name)
      }
      await waitForEvent('purchase')
      await refundPaymentWorkflow(scope).run({input:{payment_id:payment.id,amount:5}})
      await waitForEvent('order_refunded')
      const {rows} = await db.query('SELECT event_id,payload_json FROM d4u_tracking_outbox_event WHERE entity_id=$1 ORDER BY created_at',[order.id])
      expect(rows).toHaveLength(2)
      expect(rows[0].event_id).toBe('std_pay_'+payment.id)
      expect(rows[0].payload_json).toMatchObject({event_name:'purchase',value_cents:2050,items:[{quantity:2,price_cents:1025}]})
      expect(rows[1].payload_json).toMatchObject({event_name:'order_refunded',value_cents:500,metadata:{original_event_id:rows[0].event_id}})

      // A guest invoice has no cart or recipient. Exercise the real order graph
      // and payment_session_id relation before inspecting the masked dry run.
      const {result:invoice} = await createOrderWorkflow(scope).run({input:{region_id:region.id,sales_channel_id:channel.id,
        status:'pending',currency_code:'usd',metadata:{is_invoice:true},items:[{title:'Invoice',quantity:1,unit_price:15,requires_shipping:false}]}})
      const {result:[pc]} = await createOrderPaymentCollectionWorkflow(scope).run({input:{order_id:invoice.id,amount:15}})
      const attempt = await payments.createPaymentSession(pc.id,{amount:15,currency_code:'usd',provider_id:'pp_system_default',data:{}})
      const address = {address_1:'Private street',phone:'+1 202 555 0123',city:'Seattle',country_code:'us'}
      await freezePaymentContact(db,{session_id:attempt.id,collection_id:pc.id,provider_id:attempt.provider_id,
        target_type:'invoice',target_id:invoice.id,payment_version:'0',email:'payer@example.test',
        shipping_address:address,billing_address:address,amount:15,currency_code:'usd'})
      const paid = await payments.authorizePaymentSession(attempt.id,{})
      if (!paid) throw new Error('Local invoice authorization failed')
      await capturePaymentWorkflow(scope).run({input:{payment_id:paid.id,amount:15}})
      await waitForEvent('purchase',invoice.id)
      const readers = workerReaders(db)
      expect(await readers.order(order.id,true)).toHaveProperty('email')
      const snapshot = await readers.invoice(invoice.id)
      expect(snapshot).toMatchObject({id:invoice.id,total:'15',payment_collections:[
        {id:pc.id,payments:[{id:paid.id,payment_session_id:attempt.id}]}]})
      expect((await receiptContact(db,snapshot)).session_id).toBe(attempt.id)
      await dispatcher(scope).dispatch()
      await refundPaymentWorkflow(scope).run({input:{payment_id:paid.id,amount:15}})
      await waitForEvent('order_refunded',invoice.id)
      await dispatcher(scope).dispatch()
      const {rows:skips} = await db.query(`SELECT l.event_id,l.status,l.response_summary_json,l.request_summary_json,
          e.next_retry_at,e.retry_count FROM d4u_tracking_delivery_log l
        JOIN d4u_tracking_outbox_event e ON e.id=l.outbox_event_id
        WHERE l.adapter='zernio' AND l.event_id=ANY($1::text[])`,[[body.event_id,...views.map(v=>v.event_id)]])
      expect(skips).toHaveLength(4)
      for (const skip of skips) expect(skip).toEqual({event_id:skip.event_id,status:'not_supported_by_platform',
        response_summary_json:{code:skip.event_id===body.event_id ? 'missing_meta_user_match_key' : 'payment_card_viewed'},
        request_summary_json:{},next_retry_at:null,retry_count:0})
      const {rows:[log]} = await db.query("SELECT status,request_summary_json FROM d4u_tracking_delivery_log WHERE adapter='zernio' AND event_id=$1",['inv_pay_'+paid.id])
      expect(log.status).toBe('skipped_dry_run')
      const user = log.request_summary_json.body.events[0].user
      expect(user.email).toBe(createHash('sha256').update('payer@example.test').digest('hex'))
      expect(user.phone).toBe(createHash('sha256').update('12025550123').digest('hex'))
      expect(JSON.stringify(log)).not.toMatch(/payer@example|Private street|Seattle|12025550123/)
      const {rows:ga} = await db.query("SELECT * FROM d4u_tracking_delivery_log WHERE adapter='ga4_mp' ORDER BY event_id")
      expect(ga).toHaveLength(4)
      for (const [index,id] of ['inv_pay_'+paid.id,'std_pay_'+payment.id].entries()) {
        expect(ga.find(row=>row.event_id===id)).toMatchObject({event_id:id,status:'skipped_dry_run',http_status:null,request_summary_json:{
          body:{client_id:'[redacted]',events:[{name:'purchase',params:{transaction_id:id,currency:'USD',value:index ? 20.5 : 15}}]}}})
        const refund = ga.find(row=>row.event_id.startsWith('ref_') &&
          row.request_summary_json.body.events[0].params.transaction_id===id)
        expect(refund).toMatchObject({status:'skipped_dry_run',http_status:null,request_summary_json:{
          method:'POST',body:{client_id:'[redacted]',events:[{name:'refund',params:{currency:'USD',value:index ? 5 : 15}}]}}})
        expect(refund.request_summary_json.body.events[0].params).not.toHaveProperty('items')
        const {rows:[reversal]} = await db.query(`SELECT status,request_summary_json FROM d4u_tracking_delivery_log
          WHERE adapter='zernio' AND event_id=$1`,[refund.event_id])
        expect(reversal).toMatchObject({status:'skipped_dry_run',request_summary_json:{
          method:'DELETE',path:expect.stringContaining('/v2/tracking/events/'+id+'?')}})
      }
      expect(JSON.stringify(ga)).not.toMatch(/ga-private-fixture|payer@example|Private street|Seattle|12025550123|api_secret/)

      // A full refund changes the current order total. Read the new version
      // and retain the same binding checks as the Medusa graph on replay.
      const refunded = await readers.invoice(invoice.id)
      const graph = await invoiceOrderSnapshot(scope,{order_id:invoice.id},db)
      expect(Number(refunded.total)).toBe(Number(graph.total))
    })
  },
})
