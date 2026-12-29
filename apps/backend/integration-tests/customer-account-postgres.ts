import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode } from 'jsonwebtoken'
import type { AccountAuthResponse } from '../src/shared/contracts'
import type { AccountClaims } from '../src/modules/customer-account/sessions'
import importHistory from '../src/scripts/import-history'
import { hash } from 'bcryptjs'
import type { IAuthModuleService, ICustomerModuleService, MedusaContainer } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { accountService } from '../src/modules/customer-account/account'
import { accountDatabase } from '../src/modules/customer-account/database'
import { medusaAccount } from '../src/adapters/medusa-account'
import { database } from '../src/modules/payment-shared/security'

async function raceTwoProcesses(service: ReturnType<typeof accountService>, session: AccountAuthResponse) {
  const child = fork(process.argv[1],['exec',__filename],{
    env:{...process.env,ACCOUNT_TEST_ROTATION_CHILD:'1'},stdio:['ignore','ignore','inherit','ipc'],execArgv:[],
  })
  const cancelled = AbortSignal.timeout(30_000)
  const exited = once(child,'exit')
  async function receive() {
    return Promise.race([once(child,'message',{signal:cancelled}).then(([message])=>message),
      exited.then(()=>{throw new Error('Rotation worker exited before replying')})])
  }
  try {
    assert.equal(await receive(),'ready')
    const other = receive()
    const input = { refresh_token: session.refresh_token, device_id:'phone' }
    child.send(input)
    const [local,remote] = await Promise.all([service.refresh(input),other])
    assert.ok(local.refresh_token === remote.refresh_token && local.access_token === remote.access_token)
    assert.equal(local.refresh_expires_at,session.refresh_expires_at)
    assert.equal((await service.refresh(input)).refresh_token,local.refresh_token)
    return local
  } finally {
    child.kill()
    await exited
  }
}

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
  const importId = 73
  let code = ''
  const service = accountService({ db,native,secret:'isolated-otp-key', mailer: () => async (_to,_purpose,c) => { code = c },
    google: async () => ({ email,subject: email, hosted_domain:'example.test',allow_nonce_less_native:true,email_authoritative:true }) })
  if (process.env.ACCOUNT_TEST_ROTATION_CHILD === '1') {
    const input = once(process,'message')
    process.send!('ready')
    const result = await service.refresh((await input)[0])
    await new Promise<void>((resolve,reject)=>process.send!(result,error=>error ? reject(error) : resolve()))
    return
  }
  const owner = await customer.createCustomers({ email,metadata:{source:'wordpress',legacy_id:importId} })
  await service.requestOtp({email},'loopback')
  const verified = await Promise.allSettled([1,2].map(() => service.verifyOtp({email,code,first_name:'Ada'})))
  assert.equal(verified.filter(r => r.status === 'fulfilled').length,1)
  const session = verified.find(r => r.status === 'fulfilled')!.value
  assert.equal(session.customer.id,owner.id)
  assert.equal(session.customer.first_name,email.split('@')[0])
  assert.equal((await customer.retrieveCustomer(owner.id)).has_account,true)
  const raced = await Promise.allSettled([1,2].map(() => service.refresh({ refresh_token: session.refresh_token })))
  assert.equal(raced.filter(r => r.status === 'fulfilled').length,1)
  const rotated = raced.find(r => r.status === 'fulfilled')!.value
  await assert.rejects(service.refresh({ refresh_token: rotated.refresh_token }),{code:'SESSION_REVOKED'})
  const oldPassword = 'WordPress-fixture'
  const wpHash = '$wp'+await hash(createHmac('sha384','wp-sha384').update(oldPassword).digest('base64'),4)
  const history = await mkdtemp(join(tmpdir(),'d4u-v8-history-'))
  const previous = process.env.WORDPRESS_HISTORY_DIR
  async function reimport() {
    process.env.WORDPRESS_HISTORY_DIR=history
    try { await importHistory({container,args:[]}) }
    finally { if (previous === undefined) delete process.env.WORDPRESS_HISTORY_DIR
      else process.env.WORDPRESS_HISTORY_DIR=previous }
  }
  try {
    await writeFile(join(history,'customers.json'),JSON.stringify([{id:importId,email,password_hash:wpHash}]))
    for (const name of ['customer_meta','order_itemmeta','order_addresses','order_items','orders','review_media','reviews'])
      await writeFile(join(history,name+'.json'),'[]')
    await reimport()
  } catch (error) { await rm(history,{recursive:true}); throw error }
  assert.equal((await auth.listProviderIdentities({entity_id:email,provider:'wordpress'})).length,0)
  await assert.rejects(service.login({email,password:oldPassword}),{code:'INVALID_CREDENTIALS'})
  assert.equal((await service.profile(owner.id)).has_password,false)
  await service.passwordOtp(owner.id,'loopback')
  await service.changePassword(owner.id,{code,new_password:'FirstNative123'})
  const original = await service.login({email,password:'FirstNative123'})
  assert.equal(original.customer.has_password,true)
  const phone=await service.login({email,password:'FirstNative123',device_id:'phone'})
  const replay=await raceTwoProcesses(service,phone)
  const claims=decode(phone.access_token) as AccountClaims
  const legacy={actor_type:'customer',actor_id:owner.id,iat:Math.floor(Date.now()/1000)}
  const [kept] = await Promise.all([
    service.refresh({refresh_token:replay.refresh_token,device_id:'phone'}),
    service.changePassword(owner.id,{current_password:'FirstNative123',new_password:'Native1234',keep_current_device:true,
      keep_refresh_token:phone.refresh_token},claims.app_metadata!.d4u_family_id),
  ])
  await service.checkAccess(claims)
  await service.checkAccess(decode(kept.access_token) as AccountClaims)
  await assert.rejects(service.checkAccess(decode(original.access_token) as AccountClaims),{code:'SESSION_REVOKED'})
  await assert.rejects(service.checkAccess(legacy),{code:'SESSION_REVOKED'})
  try {
    await reimport()
    assert.equal((await auth.listProviderIdentities({entity_id:email,provider:'wordpress'})).length,0)
    await assert.rejects(service.login({email,password:oldPassword}),{code:'INVALID_CREDENTIALS'})
  } finally { await rm(history,{recursive:true}) }
  await assert.rejects(service.refresh({refresh_token:original.refresh_token}),{code:'SESSION_REVOKED'})
  await service.login({email,password:'Native1234'})
  const other = await customer.createCustomers({email:randomUUID()+'@example.test'})
  const a = await service.createAddress(owner.id,{first_name:'Elena',last_name:'Rossi',city:'Toronto',province:'ON',postal_code:'M5V 3L9',country_code:'CA',address_1:'100 King St',phone:'+14165552345',is_default_shipping:true})
  const b = await service.createAddress(owner.id,{first_name:'Elena',last_name:'Rossi',city:'London',country_code:'GB',address_1:'10 Downing Road',phone:'+447911123456',is_default_shipping:true})
  assert.equal((await service.addresses(owner.id)).addresses.find(x=>x.id===a.address.id)?.is_default_shipping,false)
  await assert.rejects(service.updateAddress(other.id,a.address.id,{city:'City'}),{code:'ADDRESS_NOT_FOUND'})
  await assert.rejects(service.deleteAddress(other.id,a.address.id),{code:'ADDRESS_NOT_FOUND'})
  const cleared=await service.updateAddress(owner.id,a.address.id,{is_default_shipping:true,country_code:'US',province:'NY',postal_code:'10022',address_2:null})
  assert.equal(cleared.address.province,'NY')
  assert.equal(cleared.address.address_2,null)
  await service.deleteAddress(owner.id,b.address.id)
  assert.equal((await service.addresses(owner.id)).addresses[0].country_code,'US')
  const isolated = await customer.createCustomers({email:randomUUID()+'@example.test'})
  await native.writePassword(isolated.id,isolated.email,'Unverified123')
  const old = await service.login({email:isolated.email,password:'Unverified123'})
  await service.requestOtp({email:isolated.email},'local')
  const secured = await service.verifyOtp({email:isolated.email,code})
  assert.equal(secured.customer.has_password,false)
  await assert.rejects(service.login({email:isolated.email,password:'Unverified123'}),{code:'INVALID_CREDENTIALS'})
  await assert.rejects(service.checkAccess(decode(old.access_token) as AccountClaims),{code:'SESSION_REVOKED'})
  const social = await Promise.all([1,2].map(() => service.google({id_token:'fixture'})))
  assert.ok(social.every(s=>s.customer.id===owner.id))
  assert.deepEqual(social[0].customer.linked_providers,['google'])
  await service.logout({all_devices:true},owner.id)
  await assert.rejects(service.checkAccess(claims),{code:'SESSION_REVOKED'})
  console.log('Real Medusa verified OTP and Google concurrency, two-process rotation and loss recovery, interleaved password change, immediate revocation, WP reimport and nullable address readback.')
}
