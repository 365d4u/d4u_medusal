import { createHash } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { asValue } from '@medusajs/framework/awilix'
import { Modules } from '@medusajs/framework/utils'
import { customizationRuntime } from '../../src/adapters/medusa-customization-acl'
import { dispatcher } from '../../src/lib/tracking/dispatcher'
import { database } from '../../src/modules/payment-shared/security'
import { runD4uMigrations } from '../../src/lib/d4u-migrations'
import { createCustomDraft } from '../../src/workflows/customization/orders'
import { createCombinedPaymentCard } from '../../src/workflows/customization/cards'
import { protocolFixture } from '../../tests/custom-gateway-fixture'

jest.setTimeout(60000)
const env: Record<string,string> = { BUSINESS_ENVIRONMENT:'test', PAID_NOTIFICATIONS_ENABLED:'false',
  ANALYTICS_ZERNIO_MODE:'dry_run', ANALYTICS_ZERNIO_ENABLED:'false', OCEAN_ENABLED:'true',
  OCEAN_ACCOUNT:'100000', OCEAN_TERMINAL:'card-1', OCEAN_ENVIRONMENT:'sandbox',
  OCEAN_SECURE_CODE:'fixture-secret', OCEAN_PUBLIC_KEY:'embedded-card-key' }

medusaIntegrationTestRunner({
  env,
  testSuite: ({api, getContainer, dbConfig}) => {
    env.DATABASE_URL = dbConfig.clientUrl
    afterEach(async () => { await database(dbConfig.clientUrl).end() })
    it('serializes embedded opt-in, signed XML webhook, in-page confirmation and 3DS return on one Medusa order', async () => {
      const scope = getContainer()
      const db = database(dbConfig.clientUrl)
      await runD4uMigrations(db)
      await db.query(`CREATE TABLE IF NOT EXISTS d4u_invoice_audit(id bigserial PRIMARY KEY, invoice_number text, actor_name_snapshot text,
        provenance text, actor text, source text, operation text, before_value jsonb, after_value jsonb, occurred_at timestamptz DEFAULT now())`)
      // Stub only the external provider. Keep real signed queries, HTTP routes, ledger, native order and tracking.
      const psp = protocolFixture()
      scope.register('customPaymentGateway', asValue(psp.gateway))
      const key = await scope.resolve(Modules.API_KEY).createApiKeys({ title:'Embedded', type:'publishable', created_by:'test' })
      const store = { headers:{'x-publishable-api-key':key.token}, validateStatus:()=>true }
      const rt = customizationRuntime(scope)
      const actor = {type:'staff' as const,id:'tester',role:'admin' as const,is_superadmin:true}
      const draft = await createCustomDraft(rt,{actor,body:{customer_email:'owner@example.test',product_total_cents:20000}})
      const issue = () => createCombinedPaymentCard(rt,{actor,body:{items:[{custom_order_id:draft.id,amount_cents:15000}]}})
      const card = await issue(), other = await issue()
      const path = '/store/payment-cards/'+card.access_token
      const view = (await api.get(path,store)).data
      expect(view.payment_policy.ocean_embedded).toMatchObject({enabled:true,sandbox:true})
      expect(JSON.stringify(view)).not.toMatch(/fixture-secret|embedded-card-key|secure_code/)
      const shipping = {first_name:'Recipient',last_name:'Lee',address_1:'1 Shipping Road',phone:'2065550123',
        country_code:'us',province:'WA',city:'Seattle',postal_code:'98101'}
      const billing = {...shipping,first_name:'Pat',city:'Boston',province:'MA',postal_code:'02110',address_1:'2 Billing Road'}
      const body = {payment_provider:'ocean_card',ocean_card_mode:'embedded',contact_version:1,terms_accepted:true,
        email:'payer@example.test',shipping_address:shipping,same_address:false,billing_address:billing,idempotency_key:'first'}
      const start = (patch={}) => api.post(path+'/payment-intents',{...body,...patch},store)
      for (const patch of [{terms_accepted:false},{terms_accepted:undefined},{contact_version:undefined},
        {billing_address:{...billing,province:''}},{shipping_address:{...shipping,country_code:'ca',postal_code:''}}])
        expect((await start(patch)).status).toBe(400)
      expect((await db.query('SELECT 1 FROM d4u_custom_payment_intent')).rows).toHaveLength(0)
      const first = (await api.post(path+'/intents',body,store)).data
      expect(first.ocean_session).toMatchObject({mode:'embedded',fields:{billing_firstName:'Pat',key:'embedded-card-key'}})
      const capture = (id:string, payload={}, token=card.access_token) =>
        api.post('/store/payment-cards/'+token+'/payment-intents/'+id+'/capture',payload,store)
      expect((await capture(first.id,{payment_status:'1'})).status).toBe(400)
      expect((await capture(first.id,{},other.access_token)).status).toBe(404)
      const queryRow = ({account,terminal,order_number,order_currency,order_amount}:Record<string,string>) =>
        ({account,terminal,order_number,order_currency,order_amount,auth_status:'0'})
      psp.oceanOrders.set(first.intent_no,{...queryRow(first.ocean_session.fields),payment_id:'decline',payment_results:'0'})
      const failed = await capture(first.id)
      expect([failed.status,failed.data.code]).toEqual([409,'PAYMENT_FAILED'])
      expect((await start()).data).toMatchObject({status:'failed'})
      const pair = await Promise.all([start({idempotency_key:'retry'}),start({idempotency_key:'retry'})])
      expect(pair.map(r=>r.status)).toEqual([201,201])
      const intent = pair[0].data
      expect(pair[1].data).toEqual(intent)
      expect(intent.intent_no).not.toEqual(first.intent_no)
      const fields = intent.session.fields
      expect(fields.order_number).toBe(intent.intent_no)
      const back = new URL(fields.backUrl)
      expect([back.pathname,back.searchParams.get('target'),back.searchParams.get('ref')]).toEqual(['/pay/callback','card',intent.return_ref])
      const confirm = () => api.post('/store/payment-cards/returns/confirm',{return_ref:intent.return_ref},store)
      const notify = (signature?:string,extra:Record<string,string>={}) => {
        const {body:notice} = psp.oceanNotice(fields,'op-winner',extra)
        if (signature) notice.signValue = signature
        const xml = '<response>'+Object.entries(notice).map(([k,v])=>`<${k}>${String(v).replaceAll('&','&amp;')}</${k}>`).join('')+'</response>'
        return api.post('/webhooks/oceanpayment',xml,{headers:{'content-type':'application/xml'},validateStatus:()=>true})
      }
      expect((await notify('invalid')).status).toBe(400)
      expect((await notify(undefined,{notice_type:'refund',payment_status:'other'})).data).toBe('receive-ok')
      expect((await confirm()).data).toEqual({
        status:'pending',intent_id:intent.id,method:'ocean_card',status_classification:'incomplete_or_empty',
        safe_to_retry:false,can_request_cancel:false,manual_review:false,retry_after_seconds:5,
      })
      expect((await db.query('SELECT 1 FROM d4u_custom_payment_tranche')).rows).toHaveLength(0)
      expect((await notify(undefined,{notice_type:'transaction',payment_status:'-1'})).data).toBe('receive-ok')
      psp.oceanOrders.set(intent.intent_no,{...queryRow(fields),payment_id:'op-winner',payment_results:'1'})
      const [browser,hook,returned] = await Promise.all([capture(intent.id),notify(),confirm()])
      expect([browser.status,hook.status,hook.data,returned.status]).toEqual([200,200,'receive-ok',200])
      expect(browser.data).toMatchObject({status:'settled',receipt:{amount_cents:15000,payment_method:'credit_card'}})
      expect(returned.data).toEqual({...browser.data,
        intent_id:intent.id,method:'ocean_card',status_classification:'captured',
        safe_to_retry:false,can_request_cancel:false,manual_review:false,retry_after_seconds:5,
      })
      expect((await capture(intent.id)).data).toEqual(browser.data)
      expect((await notify()).data).toBe('receive-ok')
      const {rows:[order]} = await db.query('SELECT * FROM d4u_custom_order WHERE id=$1',[draft.id])
      expect(order).toMatchObject({paid_total_cents:15000,status:'active',stage_started:true})
      const native = await scope.resolve(Modules.ORDER).retrieveOrder(order.medusa_order_id,{relations:['shipping_address']})
      expect(native.shipping_address).toMatchObject(shipping)
      expect(native.email).toEqual('owner@example.test')
      const {rows:tranches} = await db.query('SELECT * FROM d4u_custom_payment_tranche WHERE payment_card_id=$1',[card.id])
      expect(tranches).toHaveLength(1)
      expect(tranches[0].provider_payment_id).toEqual('op-winner')
      expect((await db.query('SELECT provider_payment_id,status FROM d4u_custom_payment_intent WHERE id=$1',[intent.id])).rows)
        .toEqual([{provider_payment_id:'op-winner',status:'settled'}])
      expect((await db.query(`SELECT id FROM d4u_custom_outbox_event WHERE aggregate_id=$1 AND delivery_channel='webhook'
        AND event_type='custom_payment_card.settled'`,[card.id])).rows).toHaveLength(1)
      const event = 'cst_pay_'+tranches[0].id
      expect(browser.data.receipt.tracking_purchases[0].event_id).toBe(event)
      for (let n=0;n<50;n++) {
        if ((await db.query('SELECT 1 FROM d4u_tracking_outbox_event WHERE event_id=$1',[event])).rows.length) break
        await wait(40)
      }
      await dispatcher(scope).dispatch()
      const {rows:logs} = await db.query('SELECT * FROM d4u_tracking_delivery_log WHERE event_id=$1',[event])
      expect(logs).toHaveLength(1)
      const digest = (s:string)=>createHash('sha256').update(s).digest('hex')
      const wire = logs[0].request_summary_json.body.events[0]
      expect(wire).toMatchObject({eventName:'Purchase',eventId:event,user:{
        email:digest(body.email),firstName:digest('Pat'),city:digest('Boston'),zip:digest('02110')}})
      expect(wire.user.externalId).toBeUndefined()
      expect(JSON.stringify([logs,browser.data])).not.toMatch(/payer@example|Billing Road|Shipping Road|2065550123/)
    })
  },
})
