import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accountEmail, accountInput, accountNewPassword } from '../src/account'

test('guest favorite actions carry retry-safe intent and never accept credentials in the body',()=>{
  const product_id = 'prod_1'
  for (const input of [{product_id,action:'save'},{product_id,action:'remove'},
    ...[false,true].map(expected_saved=>({product_id,action:'toggle',expected_saved}))])
    assert.deepEqual(accountInput.guestFavorite(input),input)
  for (const input of [{product_id},{product_id,action:'toggle'},{product_id,action:'add'},
    {product_id,action:'toggle',expected_saved:0},{product_id,action:'save',expected_saved:true},
    {product_id:'bad/id',action:'save'},{product_id,action:'save',token:'secret'}])
    assert.throws(()=>accountInput.guestFavorite(input))
})

test('only registration-capable sign-ins accept an optional, best-effort anonymous ID',()=>{
  for (const [parse,body] of [[accountInput.google,{id_token:'signed'}],
    [accountInput.verifyOtp,{email:'a@b.test',code:'001234'}]] as const) {
    assert.deepEqual(parse({...body,anonymous_id:'  visitor-1_2.3  '}),{...body,anonymous_id:'visitor-1_2.3'})
    for (const anonymous_id of [null,undefined,false,123,[],{},'','a b','a@b.test','a/b','x'.repeat(201)])
      assert.deepEqual(parse({...body,anonymous_id}),body)
    assert.throws(()=>parse({...body,customer_id:'other'}))
  }
  assert.throws(()=>accountInput.login({email:'a@b.test',password:'password',anonymous_id:'visitor'}))
})

test('GIS uses an opaque challenge and an optional login OTP. Wishlist changes are explicit', () => {
  assert.deepEqual(accountInput.googleChallenge({}),{})
  assert.throws(() => accountInput.googleChallenge({nonce:'custom'}))
  const body = {id_token:'signed',challenge_token:'a'.repeat(43),code:'001234'}
  assert.deepEqual(accountInput.google(body),body)
  for (const challenge_token of [null,42,'','x'.repeat(44),' '.repeat(43),'+'.repeat(43)])
    assert.throws(() => accountInput.google({...body,challenge_token}))
  assert.throws(() => accountInput.google({...body,nonce:'custom'}))
  const product_id = 'prod_123'
  assert.deepEqual(accountInput.wishlist({product_id}),{product_id})
  for (const action of ['save','add','remove','toggle']) assert.deepEqual(accountInput.wishlist({product_id,action}),{product_id,action})
  for (const input of [{action:'save'},{product_id,action:'share'},{product_id,action:'other'},{product_id:'/'}, {product_id:12}])
    assert.throws(() => accountInput.wishlist(input))
  assert.deepEqual(accountInput.wishlistShare({action:'share'}),{action:'share'})
  assert.throws(() => accountInput.wishlistShare({action:'share',product_id}))
})

test('account contracts permit one normalized mailbox, a scoped purpose and exact credential values', () => {
  assert.equal(accountEmail(' A+B@Example.Test '),'a+b@example.test')
  for (const email of ['x@y.test,z@r.test','a@b.test\r\nBcc: x@y.test','A <a@b.test>','a'.repeat(250)+'@x.test'])
    assert.throws(() => accountEmail(email))
  for (const password of ['short1','abcdefgh','0123456789','a1'+'z'.repeat(127)]) assert.throws(() => accountNewPassword(password))
  for (const password of [' abc def1 ', 'a1'+'z'.repeat(126), '密码密码密码密码1']) assert.equal(accountNewPassword(password),password)
  assert.deepEqual(accountInput.google({id_token:'signed',code:'001234',device_id:'phone'}),{id_token:'signed',code:'001234',device_id:'phone'})
  assert.throws(() => accountInput.refresh({refresh_token:'opaque',device_id:'x'.repeat(129)}))
  assert.equal(accountInput.changePassword({new_password:'Password123',keep_current_device:true}).keep_current_device,true)
  assert.throws(() => accountInput.requestOtp({email:'a@b.test',purpose:'set_password'}))
  assert.throws(() => accountInput.verifyOtp({email:'a@b.test',code:123456}))
  assert.equal(accountInput.login({email:'a@b.test',password:'  password  '}).password,'  password  ')
})

test('account contracts reject unknown keys, malformed address, profile and pagination fields', () => {
  for (const data of [{ email:'a@b.test' },{ metadata:{} },JSON.parse('{"__proto__":{}}'),{ first_name:'A\nB' },{}, { phone:'+12<x' }])
    assert.throws(() => accountInput.profile(data))
  for(const field of ['address_name','first_name','last_name','company','address_2','province','postal_code','phone'])
    assert.deepEqual(accountInput.updateAddress({[field]:null}),{[field]:null})
  for(const field of ['address_1','country_code','city','is_default_shipping']) assert.throws(()=>accountInput.updateAddress({[field]:null}))
  for (const country_code of ['gb','ZZ','USA','XK']) assert.throws(() => accountInput.updateAddress({ country_code }))
  for (const country_code of ['US','CA','GB','CN','RE','AQ']) assert.deepEqual(accountInput.updateAddress({country_code}),{country_code})
  assert.throws(() => accountInput.updateAddress({ is_default_shipping: 'true' }))
  assert.throws(() => accountInput.createAddress({ country_code: 'US' }))
  assert.throws(() => accountInput.createAddress({ country_code:'CA',city:'x',address_1:'a',customer_id:'x' }))
  for (const q of [{limit:0},{limit:'51'},{offset:-1},{limit:[1]},{fields:'*'}]) assert.throws(() => accountInput.orders(q))
  assert.deepEqual(accountInput.orders({ limit:'50',offset:'0' }),{limit:50,offset:0})
})
