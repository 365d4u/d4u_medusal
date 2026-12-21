import { createHmac, randomUUID } from 'node:crypto'
import { hash } from 'bcryptjs'
import { asValue } from '@medusajs/framework/awilix'
import { createMedusaContainer, MedusaError } from '@medusajs/framework/utils'
import { CustomerEmailPass } from '../src/modules/customer-emailpass'
import WordPressAuth from '../src/modules/wordpress-auth/service'
import { medusaAccount } from '../src/adapters/medusa-account'
import type { Row } from '../src/modules/customization/store'
import type { PGlite } from '@electric-sql/pglite'
import type { AccountDependencies } from '../src/modules/customer-account/account'
import { Migration20261212200000 as V10 } from '../src/modules/customer-account/migrations/Migration20261212200000'
import { accountSchemaV8 } from '../src/modules/customer-account/schema-v8'
import { accountSchemaV7 } from '../src/modules/customer-account/schema-v7'

export async function accountFixture(pg: PGlite, secret: string, initialize = true) {
  if (initialize) {
    const migration = new V10(null!,null!)
    await migration.up()
    for (const sql of [...accountSchemaV7,...accountSchemaV8,...migration.getQueries()]) await pg.query(String(sql))
  }
  const users: Row[] = [{id:'cus_account',email:'pre@account.test',metadata:{private:1},has_account:false}]
  const identities: Row[] = []
  const providers: Row[] = []
  const addresses: Row[] = [{id:'addr_other',customer_id:'other',country_code:'ca',metadata:{private:1}}]
  const customers = {
    async listCustomers(filter: Row) { return users.filter(c=>Object.keys(filter).every(k=>k === 'q' ? c.email.toLowerCase().includes(filter.q) : c[k]===filter[k])) },
    async retrieveCustomer(id: string) { return users.find(c=>c.id===id)! },
    async createCustomers(input: Row) { const row = {id:randomUUID(),...input}; users.push(row); return row },
    async updateCustomers(id: string,input: Row) { return Object.assign(await this.retrieveCustomer(id),input) },
    async listCustomerAddresses(filter: Row) {
      return addresses.filter(a=>Object.entries(filter).every(([key,value])=>Array.isArray(value) ? value.includes(a[key]) : value===a[key]))
    },
    async createCustomerAddresses(input: Row[]) {
      const created = input.map(row=>({id:randomUUID(),is_default_billing:false,is_default_shipping:false,...row}))
      addresses.push(...created)
      return created
    },
    async updateCustomerAddresses(selector: Row, input: Row) {
      return (await this.listCustomerAddresses(selector)).map(a=>Object.assign(a,input))
    },
    async deleteCustomerAddresses(ids: string[]) { for(const id of ids) addresses.splice(addresses.findIndex(a=>a.id===id),1) },
  }
  const emailpass = new CustomerEmailPass({logger:console},{hashConfig:{logN:10,r:8,p:1}})
  const wp = new WordPressAuth()
  const providerStore = (provider: string) => ({
    async retrieve({entity_id}: {entity_id: string}) {
      const pi = providers.find(p=>p.entity_id===entity_id && p.provider===provider)
      if (!pi) throw new MedusaError(MedusaError.Types.NOT_FOUND,'Identity missing')
      return {...identities.find(i=>i.id===pi.auth_identity_id),provider_identities:[pi]}
    },
    async update(entity_id: string,input: Row) {
      Object.assign((await this.retrieve({entity_id})).provider_identities[0],input)
      return this.retrieve({entity_id})
    },
  })
  const auth = {
    async listAuthIdentities(f: Row) { return identities.filter(i=>f.id ? f.id.includes(i.id) : i.app_metadata.customer_id===f.app_metadata.customer_id)
      .map(i=>({...i,provider_identities:providers.filter(p=>p.auth_identity_id===i.id)})) },
    async createAuthIdentities(input: Row) {
      const row={id:randomUUID(),app_metadata:input.app_metadata}
      identities.push(row)
      for (const provider of input.provider_identities ?? []) {
        await this.createProviderIdentities({...provider,auth_identity_id:row.id})
      }
      return row
    },
    async retrieveAuthIdentity(id: string) { return identities.find(i=>i.id===id) },
    async listAuthMfa() { return [] },
    async listProviderIdentities(f: Row) { return providers.filter(p=>Object.entries(f).every(([k,v])=>p[k]===v)) },
    async createProviderIdentities(input: Row) { providers.push({id:randomUUID(),...input}) },
    async deleteProviderIdentities(ids: string[]) { for(const id of ids) providers.splice(providers.findIndex(p=>p.id===id),1) },
    async updateProvider(provider: string,input: Row) { return emailpass.update(input,providerStore(provider)) },
    async authenticate(provider: string,input: Row) {
      return (provider==='wordpress' ? wp : emailpass).authenticate(input,providerStore(provider) as any)
    },
  }
  const services: Row = {auth,customer:customers,configModule:{projectConfig:{http:{jwtSecret:secret}}}}
  const scope = createMedusaContainer()
  for (const [name,service] of Object.entries(services)) scope.register(name,asValue(service))
  scope.register('logger',asValue(console))
  const native = medusaAccount(scope)
  const messages: {email:string;purpose:string;code:string}[] = []
  const deps: AccountDependencies = {
    native,secret:'fixture-otp-only',
    db:{run:run=>run({query:pg.query.bind(pg),lock:async()=>{},transaction:fn=>pg.transaction(fn)})},
    mailer:()=>async (email,purpose,code)=>{messages.push({email,purpose,code})},
    google:async token=>({hosted_domain:'account.test',allow_nonce_less_native:true,email_authoritative:true,subject:'subject',email:token==='second'?'changed@account.test':'pre@account.test'}),
  }
  async function wordpress(email: string,password: string) {
    const customer = await customers.createCustomers({email,has_account:true})
    const identity = await auth.createAuthIdentities({app_metadata:{customer_id:customer.id}})
    const password_hash = '$wp'+await hash(createHmac('sha384','wp-sha384').update(password).digest('base64'),4)
    await auth.createProviderIdentities({provider:'wordpress',entity_id:email,auth_identity_id:identity.id,provider_metadata:{password_hash}})
  }
  return {deps,users,providers,messages,wordpress,addresses,auth,emailpass,customers}
}
