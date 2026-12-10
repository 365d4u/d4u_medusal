import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { hash } from 'bcryptjs'
import type { IAuthModuleService, ICustomerModuleService, MedusaContainer } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { accountService } from '../src/modules/customer-account/account'
import { accountDatabase } from '../src/modules/customer-account/database'
import { medusaAccount } from '../src/adapters/medusa-account'
import { database } from '../src/modules/payment-shared/security'

/** Run with medusa exec in an isolated migrated local PostgreSQL test project. */
export default async function probe({ container }: { container: MedusaContainer }) {
  assert.equal(process.env.ACCOUNT_TEST_LOCAL_PG,'1')
  assert.equal(new URL(process.env.DATABASE_URL!).hostname,'127.0.0.1')
  const pg = database(process.env.DATABASE_URL!)
  const db = accountDatabase(pg)
  const native = medusaAccount(container)
  const customer = container.resolve<ICustomerModuleService>(Modules.CUSTOMER)
  const auth = container.resolve<IAuthModuleService>(Modules.AUTH)
  const email = randomUUID() + '@example.test'
  const owner = await customer.createCustomers({ email })
  let code = ''
  const service = accountService({ db,native,secret:'isolated-otp-key', mailer: () => async (_to,_purpose,c) => { code = c },
    google: async () => ({ email,subject: email }) })
  await service.requestOtp({email},'loopback')
  const verified = await Promise.allSettled([1,2].map(() => service.verifyOtp({email,code,first_name:'Ada'})))
  assert.equal(verified.filter(r => r.status === 'fulfilled').length,1)
  const session = verified.find(r => r.status === 'fulfilled')!.value
  assert.equal(session.customer.id,owner.id)
  assert.equal(session.customer.first_name,'Ada')
  assert.equal((await customer.retrieveCustomer(owner.id)).has_account,true)
  const raced = await Promise.allSettled([1,2].map(() => service.refresh({ refresh_token: session.refresh_token })))
  assert.equal(raced.filter(r => r.status === 'fulfilled').length,1)
  const rotated = raced.find(r => r.status === 'fulfilled')!.value
  await assert.rejects(service.refresh({ refresh_token: rotated.refresh_token }),{code:'SESSION_REVOKED'})
  const oldPassword = 'WordPress-fixture'
  const wpHash = '$wp'+await hash(createHmac('sha384','wp-sha384').update(oldPassword).digest('base64'),4)
  await auth.createAuthIdentities({app_metadata:{customer_id:owner.id},provider_identities:[{
    entity_id:email,provider:'wordpress',provider_metadata:{password_hash:wpHash},
  }]})
  const migrated = await service.login({email,password:oldPassword})
  assert.equal(migrated.migrated_legacy_password,true)
  assert.equal(migrated.customer.has_password,true)
  assert.equal((await auth.listProviderIdentities({entity_id:email,provider:'wordpress'})).length,0)
  assert.equal((await auth.authenticate('customer-emailpass',{body:{email,password:oldPassword}})).success,true)
  await service.changePassword(owner.id,{current_password:oldPassword,new_password:'Native1234'})
  await assert.rejects(service.refresh({refresh_token:migrated.refresh_token}),{code:'SESSION_REVOKED'})
  await service.login({email,password:'Native1234'})
  const other = await customer.createCustomers({email:randomUUID()+'@example.test'})
  const a = await service.createAddress(owner.id,{city:'Toronto',province:'ON',country_code:'CA',address_1:'Street',is_default_shipping:true})
  const b = await service.createAddress(owner.id,{city:'London',country_code:'GB',address_1:'Road',is_default_shipping:true})
  assert.equal((await service.addresses(owner.id)).addresses.find(x=>x.id===a.address.id)?.is_default_shipping,false)
  await assert.rejects(service.updateAddress(other.id,a.address.id,{city:'City'}),{code:'ADDRESS_NOT_FOUND'})
  await assert.rejects(service.deleteAddress(other.id,a.address.id),{code:'ADDRESS_NOT_FOUND'})
  await service.updateAddress(owner.id,a.address.id,{is_default_shipping:true,country_code:'US'})
  await service.deleteAddress(owner.id,b.address.id)
  assert.equal((await service.addresses(owner.id)).addresses[0].country_code,'US')
  const social = await Promise.all([1,2].map(() => service.google({id_token:'fixture'})))
  assert.ok(social.every(s=>s.customer.id===owner.id))
  assert.deepEqual(social[0].customer.linked_providers,['google'])
  console.log('Real Medusa Auth, Customer, address workflows, concurrent OTP/Google/refresh and WP-to-scrypt upgrade passed.')
}
