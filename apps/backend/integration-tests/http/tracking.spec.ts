import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { Modules } from '@medusajs/framework/utils'
import { capturePaymentWorkflow, createOrderPaymentCollectionWorkflow, createOrderWorkflow,
  refundPaymentWorkflow } from '@medusajs/medusa/core-flows'
import { SERVER_TRACKING_EVENTS } from '../../src/shared/contracts'
import { database } from '../../src/modules/payment-shared/security'
import { setTimeout as wait } from 'node:timers/promises'

jest.setTimeout(60000)
const env: Record<string,string> = {ANALYTICS_ZERNIO_MODE:'dry_run',ANALYTICS_ZERNIO_ENABLED:'false',
  ANALYTICS_STORE_OUTBOX_EVENTS:'lead',PAID_NOTIFICATIONS_ENABLED:'false',STAFF_ACCESS_ENABLED:'true'}
medusaIntegrationTestRunner({
  env,
  testSuite:({api,getContainer,dbConfig})=>{
    env.DATABASE_URL = dbConfig.clientUrl
    afterEach(async ()=>{ await database(dbConfig.clientUrl).end() })
    it('guards the HTTP routes and projects real Medusa captures and refunds into the migrated tracking tables',async ()=>{
      const scope = getContainer()
      const db = database(dbConfig.clientUrl)
      const key = await scope.resolve(Modules.API_KEY).createApiKeys({title:'Tracking',type:'publishable',created_by:'test'})
      const options = {headers:{'x-publishable-api-key':key.token},validateStatus:()=>true}
      const body = {event_id:'web_click',event_name:'lead',source:'web'}
      for (const event_name of SERVER_TRACKING_EVENTS) {
        const response = await api.post('/store/tracking/events',{...body,event_name},options)
        expect(response.status).toEqual(400)
        expect(response.data.code).toEqual('INVALID_TRACKING_INPUT')
      }
      expect((await api.post('/store/tracking/events',body,options)).data).toEqual({event_id:body.event_id,queued:true})
      // Both endpoints share the same IP budget. Rejected events count too.
      for (let used=SERVER_TRACKING_EVENTS.length+1;used<60;used++) {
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
      async function waitForEvent(name: string) {
        for (let attempt=0;attempt<50;attempt++) {
          const {rows} = await db.query('SELECT event_id FROM d4u_tracking_outbox_event WHERE event_name=$1 AND entity_id=$2',[name,order.id])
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
    })
  },
})
