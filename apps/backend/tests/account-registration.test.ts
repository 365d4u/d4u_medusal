import { emailLocalPart, googleName } from '../src/modules/customer-account/customer-name'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { accountService } from '../src/modules/customer-account/account'
import { accountFixture } from './account-fixture'
import { fixture } from './customization-fixture'

const email = 'pre@account.test'
const padded = '  Pre@Account.Test  '

async function setup(t: TestContext) {
  const { pg } = await fixture()
  t.after(() => pg.close())
  const f = await accountFixture(pg,'local-only')
  const user = f.users[0]
  user.email = padded
  return { ...f, user, service: accountService(f.deps) }
}

test('registration names use a normalized mailbox or a nonempty bounded Google claim',()=>{
  assert.equal(emailLocalPart('  User.42+Tag@Example.Test '),'user.42+tag')
  assert.throws(()=>emailLocalPart('broken@@example.test'))
  assert.equal(googleName({name:'  ',given_name:' Ann ',family_name:'Lee'}),'Ann Lee')
  assert.equal(googleName({name:' \u0000 '}),undefined)
  assert.equal(googleName({name:'A'.repeat(130)})?.length,100)
})

test('Google claims a single padded guest in place and normalizes the email in the same update',async t=>{
  const { user, users, customers, service } = await setup(t)
  const update = t.mock.method(customers,'updateCustomers')
  const session = await service.google({id_token:'first'})
  assert.equal(session.customer.id,user.id)
  assert.equal(session.customer.email,email)
  assert.equal(user.has_account,true)
  assert.equal(users.length,1)
  assert.deepEqual(update.mock.calls.map(call=>call.arguments),[[user.id,{has_account:true,email,first_name:'pre',last_name:null}]])
})

test('returning Google sign-in recognizes a padded member mailbox and verifies its credentials',async t=>{
  const { user, deps, service } = await setup(t)
  user.has_account = true
  const first = await service.google({id_token:'first'})
  assert.equal(first.customer.id,user.id)
  // Model a historical local credential added after the Google link.
  await deps.native.writePassword(user.id,email,'Unverified123')
  assert.equal((await service.profile(user.id)).has_password,true)
  const returning = await service.google({id_token:'first'})
  assert.equal(returning.customer.id,user.id)
  assert.equal(returning.customer.has_password,false)
  assert.equal(user.email,padded)
})

test('a padded member receives the first password code and can set, change and use one normalized credential',async t=>{
  const { user, messages, providers, service } = await setup(t)
  user.has_account = true
  await service.passwordOtp(user.id,'local')
  assert.equal(messages[0].email,email)
  assert.equal(messages[0].purpose,'set_password')
  const password = 'FirstPass123'
  await service.changePassword(user.id,{code:messages[0].code,new_password:password})
  assert.equal((await service.login({email,password})).customer.id,user.id)
  await service.changePassword(user.id,{current_password:password,new_password:'ChangedPass123'})
  assert.deepEqual(providers.map(p=>p.entity_id),[email])
  assert.equal((await service.login({email,password:'ChangedPass123'})).customer.id,user.id)
  assert.equal(user.email,padded)
})

test('guest promotion refuses ambiguous or changed ownership and leaves an established member alone',async t=>{
  const { user, users, customers, deps } = await setup(t)
  const other = {id:'other',email,has_account:false}
  users.push(other)
  const update = t.mock.method(customers,'updateCustomers')
  const conflict = {status:409,code:'IDENTITY_CONFLICT'}
  await assert.rejects(deps.native.ensure(email),conflict)
  other.has_account = true
  assert.equal((await deps.native.ensure(email)).id,other.id)
  await assert.rejects(deps.native.ensure(email,undefined,user.id),conflict)
  assert.equal(update.mock.callCount(),0)
  users.pop()
  update.mock.mockImplementationOnce(async()=>{
    users.push(other)
    throw new Error('Duplicate customer')
  })
  await assert.rejects(deps.native.ensure(email),conflict)
  assert.equal(update.mock.callCount(),1)
  assert.equal(user.has_account,false)
  assert.equal(user.email,padded)
})
