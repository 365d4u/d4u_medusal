import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { Modules } from '@medusajs/framework/utils'
import { asValue } from '@medusajs/framework/awilix'
import { setTimeout as wait } from 'node:timers/promises'
import { medusaAccount } from '../../src/adapters/medusa-account'
import { registration } from '../../src/lib/tracking/authoritative'
import { workerReaders } from '../../src/lib/tracking/worker-readers'
import { dispatcher } from '../../src/lib/tracking/dispatcher'
import type { AccountDependencies } from '../../src/modules/customer-account/account'
import { accountDatabase } from '../../src/modules/customer-account/database'
import { database } from '../../src/modules/payment-shared/security'
import { runD4uMigrations } from '../../src/lib/d4u-migrations'
import { attribution } from '../../src/modules/tracking/service'

jest.setTimeout(60000)
const env: Record<string,string> = {ANALYTICS_ZERNIO_MODE:'dry_run',ANALYTICS_ZERNIO_ENABLED:'false',
  ANALYTICS_GA4_MP_ENABLED:'true',ANALYTICS_GA4_MP_MODE:'dry_run'}
medusaIntegrationTestRunner({
  env,
  testSuite:({api,getContainer,dbConfig})=>{
    env.DATABASE_URL = dbConfig.clientUrl
    afterEach(async ()=>{ await database(dbConfig.clientUrl).end() })
    it('inherits the pre-login session exactly once for OTP and Google and isolates shared devices',async ()=>{
      const scope = getContainer()
      const db = database(dbConfig.clientUrl)
      await runD4uMigrations(db)
      const key = await scope.resolve(Modules.API_KEY).createApiKeys({title:'Registration',type:'publishable',created_by:'test'})
      const options = {headers:{'x-publishable-api-key':key.token}}
      let otp = ''
      // Only the external mail and Google services are simulated.
      const deps: AccountDependencies = {
        db:accountDatabase(db),native:medusaAccount(scope),secret:'local-registration-test',
        mailer:()=>async (_email,_purpose,code)=>{ otp = code },
        google:async subject=>({subject,email:subject+'@account.test',hosted_domain:'account.test',
          email_authoritative:true,allow_nonce_less_native:true}),
        onRegistered:(id,method)=>registration(db,id,method),
      }
      scope.register('accountDependencies',asValue(deps))
      const auth = async (path:string,body:object)=>{
        const response = await api.post('/store/account/auth/'+path,body,options)
        expect(response.status).toBe(200)
        expect(response.data.access_token).toBeTruthy()
        return response.data.customer.id as string
      }
      async function projected(id:string) {
        for (let attempt=0;attempt<50;attempt++) {
          const {rows} = await db.query("SELECT event_id,payload_json FROM d4u_tracking_outbox_event WHERE customer_id=$1 AND event_name='complete_registration'",[id])
          if (rows.length) {
            expect(rows).toHaveLength(1)
            expect(rows[0].event_id).toBe('cust_reg_'+id)
            return rows[0].payload_json.attribution
          }
          await wait(50)
        }
        throw new Error('Missing registration outbox event')
      }
      for (const method of ['otp','google']) {
        const anonymous_id = 'visitor_'+method
        const fbclid = 'fb_click_'+method
        const first_touch = {utm_source:'social',utm_medium:'paid',utm_campaign:method,fbclid,
          fbp:'fb.1.100.200',fbc:'fb.1.1767225600000.'+fbclid,ad_id:'ad_'+method}
        const last_touch = {utm_source:'search',utm_medium:'cpc',utm_campaign:'later',utm_content:'ring',
          utm_term:'gold',gclid:'google_'+method,ad_id:'last_'+method,ga_client_id:'123.456',ga_session_id:'1767225700'}
        const source = {anonymous_id,first_touch,last_touch,zernio_visitor_id:'visitor_id'}
        await api.post('/store/tracking/attribution',source,options)
        const email = 'otp@account.test'
        if (method==='otp') await api.post('/store/account/auth/otp/request',{email},options)
        const id = method==='otp' ? await auth('otp/verify',{email,code:otp,anonymous_id}) :
          await auth('google',{id_token:'google',anonymous_id})
        expect(await projected(id)).toMatchObject(source)
        expect(await workerReaders(db).customer(id,true)).toHaveProperty('email',method+'@account.test')
        expect(await attribution(db,'customer',id)).toMatchObject({anonymous_id,customer_id:id,
          first_touch_json:first_touch,last_touch_json:last_touch,first_ad_id:first_touch.ad_id,last_ad_id:last_touch.ad_id,
          fbclid:first_touch.fbclid,gclid:last_touch.gclid,fbp:first_touch.fbp,fbc:first_touch.fbc})
        expect((await attribution(db,'session',anonymous_id)).customer_id).toBe(id)
        await dispatcher(scope).dispatch()
        const {rows} = await db.query(`SELECT adapter,status,request_summary_json FROM d4u_tracking_delivery_log
          WHERE event_id=$1 ORDER BY adapter`,['cust_reg_'+id])
        expect(rows).toMatchObject([
          {adapter:'ga4_mp',status:'skipped_dry_run',request_summary_json:{body:{client_id:'[redacted]',
            events:[{name:'sign_up',params:{method:method==='otp' ? 'email_otp' : 'google',session_id:'[redacted]'}}]}}},
          {adapter:'zernio',status:'skipped_dry_run',request_summary_json:{body:{events:[{eventName:'CompleteRegistration'}]}}},
        ])
        expect(JSON.stringify(rows[0])).not.toMatch(/123\.456|1767225700|@account|visitor_|user_id/)
      }
      for (const body of [{id_token:'other',anonymous_id:'visitor_otp'},{id_token:'invalid',anonymous_id:'bad/id'},
        {id_token:'legacy'}]) {
        const id = await auth('google',body)
        expect(await projected(id)).toEqual({})
        expect(await attribution(db,'customer',id)).toBeUndefined()
      }
      const returning = await auth('google',{id_token:'google',anonymous_id:'visitor_otp'})
      expect((await projected(returning)).anonymous_id).toBe('visitor_google')

      // A later authenticated browser sync must not reintroduce the previous owner's touches.
      const {data:other} = await api.post('/store/account/auth/google',{id_token:'other'},options)
      const customer_id = other.customer.id
      await api.post('/store/tracking/attribution',{customer_id,anonymous_id:'visitor_otp'},
        {headers:{...options.headers,authorization:'Bearer '+other.access_token}})
      expect(await attribution(db,'customer',customer_id)).toMatchObject({first_touch_json:null,last_touch_json:null})

      const anonymous_id = 'concurrent'
      await api.post('/store/tracking/attribution',{anonymous_id,first_touch:{ad_id:'one_owner'}},options)
      const ids = await Promise.all(['alpha','beta'].map(id_token=>auth('google',{id_token,anonymous_id})))
      const sources = await Promise.all(ids.map(projected))
      const owner = (await attribution(db,'session',anonymous_id)).customer_id
      expect(ids).toContain(owner)
      for (const [index,id] of ids.entries()) {
        if (id===owner) expect(sources[index].first_touch).toEqual({ad_id:'one_owner'})
        else {
          expect(sources[index]).toEqual({})
          expect(await attribution(db,'customer',id)).toBeUndefined()
        }
      }
    })
  },
})
