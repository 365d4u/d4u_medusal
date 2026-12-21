import { randomUUID } from 'node:crypto'
import { sign } from 'jsonwebtoken'
import { asValue } from '@medusajs/framework/awilix'
import { Modules } from '@medusajs/framework/utils'
import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { medusaAccount } from '../../src/adapters/medusa-account'
import { accountService, type AccountDependencies } from '../../src/modules/customer-account/account'
import { accountDatabase } from '../../src/modules/customer-account/database'
import { LEGACY_CONTENT } from '../../src/modules/legacy-content'
import { database } from '../../src/modules/payment-shared/security'

jest.setTimeout(90000)
const env: Record<string,string> = { BUSINESS_ENVIRONMENT:'test', STAFF_ACCESS_ENABLED:'true', ANALYTICS_ZERNIO_ENABLED:'false' }

medusaIntegrationTestRunner({
  env,
  testSuite: ({ api, getContainer, dbConfig }) => {
    env.DATABASE_URL = dbConfig.clientUrl
    afterEach(async () => { await database(dbConfig.clientUrl).end() })

    it('keeps native registration closed while verified accounts, self-service and admin customers work',async () => {
      const scope = getContainer()
      const db = database(dbConfig.clientUrl)
      const customers = scope.resolve(Modules.CUSTOMER)
      const key = await scope.resolve(Modules.API_KEY).createApiKeys({title:'Accounts',type:'publishable',created_by:'test'})
      const store = {headers:{'x-publishable-api-key':key.token}}
      const bearer = (token: string) => ({headers:{...store.headers,authorization:'Bearer '+token}})
      const email = 'alice@gmail.com'
      const member = await customers.createCustomers({email,has_account:true})
      const password = 'TestPassword123'
      const counts = async () => (await db.query(`SELECT
        (SELECT count(*)::int FROM auth_identity) AS identities,
        (SELECT count(*)::int FROM provider_identity) AS providers,
        (SELECT count(*)::int FROM customer WHERE lower(trim(email))=$1) AS customers`,[email])).rows[0]
      const before = await counts()
      expect(before.customers).toBe(1)
      const denied = async (path:string, body:object, options = store) => {
        const result = await api.post(path,body,{...options,validateStatus:()=>true})
        expect(result.status).toBe(410)
        expect(result.data).toEqual({code:'NATIVE_CUSTOMER_REGISTRATION_DISABLED',
          message:expect.stringContaining('/store/account/auth/')})
      }
      for (const address of ['Alice@gmail.com',email]) {
        for (const provider of ['customer-emailpass','emailpass']) {
          await denied('/auth/customer/'+provider+'/register',{email:address,password})
        }
        await denied('/store/customers',{email:address})
        expect(await counts()).toEqual(before)
      }
      // A missing field or invalid payload must not reach the native validators.
      await denied('/auth/customer/customer-emailpass/register/',{})
      await denied('/store/customers/',{email:'invalid'})
      expect(await counts()).toEqual(before)

      // Only Google token verification and the external mail transport are simulated.
      const messages: {to:string,purpose:string,code:string}[] = []
      let nonce = ''
      const deps: AccountDependencies = {
        db:accountDatabase(db),native:medusaAccount(scope),secret:'local-registration-test',
        mailer:()=>async (to,purpose,code)=>{ messages.push({to,purpose,code}) },
        google:async address=>({subject:'subject-'+address,email:address,hosted_domain:null,email_authoritative:true,nonce}),
      }
      scope.register('accountDependencies',asValue(deps))
      const post = async (path:string, body:object, options = store) => {
        const response = await api.post('/store/account/'+path,body,options)
        expect(response.status).toBe(200)
        return response.data
      }
      const google = async (address:string) => {
        const challenge = await post('auth/google/challenge',{})
        nonce = challenge.nonce
        return post('auth/google',{id_token:address,challenge_token:challenge.challenge_token})
      }
      const setPassword = async (address:string, token:string) => {
        await post('password/otp',{},bearer(token))
        expect(messages.at(-1)).toMatchObject({to:address,purpose:'set_password'})
        await post('password',{code:messages.at(-1)!.code,new_password:password,keep_current_device:true},bearer(token))
      }
      const linked = await google(email)
      expect(linked.customer.id).toBe(member.id)
      const me = bearer(linked.access_token)
      await setPassword(email,linked.access_token)
      const established = await counts()
      for (const address of ['Alice@gmail.com',email]) {
        await denied('/store/customers',{email:address},me)
        await denied('/auth/customer/customer-emailpass/register',{email:address,password})
      }
      expect(await counts()).toEqual(established)
      expect((await google(email)).customer.id).toBe(member.id)
      await post('auth/otp/request',{email})
      expect(messages.at(-1)).toMatchObject({to:email,purpose:'login'})
      expect((await post('auth/otp/verify',{email,code:messages.at(-1)!.code})).customer.id).toBe(member.id)
      expect((await post('auth/password/login',{email,password})).customer.id).toBe(member.id)
      expect((await api.get('/store/customers/me',me)).data.customer.id).toBe(member.id)
      expect((await api.post('/store/customers/me',{first_name:'Alice'},me)).data.customer.first_name).toBe('Alice')
      await api.post('/store/customers/me/addresses',{address_1:'Main St',city:'London',country_code:'gb'},me)
      expect((await api.get('/store/customers/me/addresses',me)).data.count).toBe(1)
      await scope.resolve(LEGACY_CONTENT).createContentRecords({key:'wishlist:'+member.id,payload:{ids:['prod_saved']}})
      expect((await api.get('/store/customers/me/wishlist',me)).data.ids).toEqual(['prod_saved'])
      expect((await api.post('/store/customers/me/wishlist',{action:'share'},me)).data.token).toBeTruthy()
      expect((await api.get('/store/customers/me/legacy-orders',me)).data.orders).toEqual([])
      await post('auth/otp/request',{email,purpose:'password_reset'})
      await accountService(deps).drainAuthMailOutbox()
      expect(messages.at(-1)).toMatchObject({to:email,purpose:'password_reset'})
      const reset = await post('auth/password/reset',{email,code:messages.at(-1)!.code,new_password:'ResetPassword123'})
      expect(reset.customer.id).toBe(member.id)
      expect(await counts()).toEqual(established)

      const padded = await customers.createCustomers({email:'  Member@Gmail.com  ',has_account:true})
      expect(padded.email).toBe('  Member@Gmail.com  ')
      const existing = await google('member@gmail.com')
      expect(existing.customer.id).toBe(padded.id)
      await setPassword('member@gmail.com',existing.access_token)
      await post('password',{current_password:password,new_password:'Changed123'},bearer(existing.access_token))
      expect((await post('auth/password/login',{email:'member@gmail.com',password:'Changed123'})).customer.id).toBe(padded.id)
      const guest = await customers.createCustomers({email:'  Guest@Gmail.com ',has_account:false})
      expect(guest.email).toBe('  Guest@Gmail.com ')
      expect((await google('guest@gmail.com')).customer.id).toBe(guest.id)
      expect(await customers.retrieveCustomer(guest.id)).toMatchObject({email:'guest@gmail.com',has_account:true})

      const user = await scope.resolve(Modules.USER).createUsers({email:'admin@example.test'})
      await db.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)',
        [randomUUID(),'staff:'+user.id,{enabled:true,super_admin:true,pages:[]}])
      const token = sign({actor_id:user.id,actor_type:'user',auth_identity_id:randomUUID()},
        scope.resolve('configModule').projectConfig.http.jwtSecret!)
      const admin = {headers:{authorization:'Bearer '+token}}
      const created = await api.post('/admin/customers',{email:'managed@example.test'},admin)
      expect(created.data.customer.email).toBe('managed@example.test')
      expect((await api.get('/admin/customers',{...admin,params:{id:created.data.customer.id}})).data.count).toBe(1)
    })
  },
})
