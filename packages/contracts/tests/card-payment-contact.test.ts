import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assertCardOceanMode,
  assertCardPaymentContact,
  assertStoredCardPaymentContact,
  ContractValidationError,
  PAYMENT_CONTACT_LIMITS,
  validatePaymentAddress,
  validatePaymentEmail,
  validatePaymentPhone,
} from '../src'

const address = { first_name:'C',last_name:'Receiver',address_1:' 1 Main ',city:'Queens',province:'NY',
  country_code:'US',phone:'2125550194',postal_code:'11101' }
const input = {contact_version:1,email:'  B@EXAMPLE.TEST ',shipping_address:address}
test('only a matching card or wallet opt-in with v1 contact and explicit terms can embed',()=>{
  for (const payment_provider of ['ocean_card','ocean_applepay']) {
    const key = payment_provider + '_mode'
    const body = {payment_provider,...input,[key]:'embedded',terms_accepted:true}
    assert.equal(assertCardOceanMode(body),'embedded')
    assert.equal(assertCardOceanMode({payment_provider}),'hosted')
    assert.equal(assertCardOceanMode({payment_provider,[key]:'hosted'}),'hosted')
    for (const patch of [{[key]:'auto'},{[key]:null},{terms_accepted:false},{terms_accepted:'true'},
      {terms_accepted:undefined},{contact_version:undefined},{payment_provider:'paypal_ppcp'},
      {ocean_card_mode:'embedded',ocean_applepay_mode:'embedded'}])
      assert.throws(()=>assertCardOceanMode({...body,...patch}),ContractValidationError)
  }
})

test('unified contact preserves global names (O\'Brien, Jean-Luc, José, Jr., non-Latin) and rejects junk, digits, emoji, HTML and URLs', () => {
  for (const [first_name, last_name] of [
    ['陈', "O'Brien"],
    ['Jean-Luc', 'Picard'],
    ['José', 'St. Claire Jr.'],
    ['山田', '太郎'],
    ['Владимир', 'Петров'],
  ] as const) {
    const contact = assertCardPaymentContact({ ...input, shipping_address: { ...address, first_name, last_name } }, 'ocean_card')!
    assert.equal(contact.billing_address.first_name, first_name)
    assert.equal(contact.billing_address.last_name, last_name)
  }
  for (const badName of [
    'John123', '12345', '💍', 'Alex 💍', '<script>', 'A"B', 'http://evil.test', 'https://a.test', 'www.spam.com',
    "'''", '---', '—+♥', 'John@home', 'Alex\nSmith', 'a'.repeat(51),
  ]) {
    for (const key of ['first_name', 'last_name'] as const) {
      assert.throws(() => assertCardPaymentContact({
        ...input, shipping_address: { ...address, [key]: badName },
      }, 'ocean_card'), ContractValidationError, `Expected reject ${key}=${badName}`)
    }
  }
  for (const badPhone of ['123', '123456', 'abc', '---', '1234567 💍', '+1 212 CALLNOW', '1'.repeat(21), '1'.repeat(51)]) {
    assert.ok(validatePaymentPhone(badPhone), `Expected reject phone=${badPhone}`)
  }
  for (const goodPhone of ['2125550194', '+1 (212) 555-0194', '+1 (212) 555-0194 ext. 204', '206.555.0123 x42', '+86 138 0013 8000', '1'.repeat(20)]) {
    assert.equal(validatePaymentPhone(goodPhone), null, `Expected accept phone=${goodPhone}`)
  }
  for (const badCity of ['12345', '---', 'New York 🗽', '<script>', 'www.city.com', 'C'.repeat(101), 'NY\nCity']) {
    assert.ok(validatePaymentAddress({ ...address, city: badCity }).city, `Expected reject city=${badCity}`)
  }
  for (const badAddr of ['1 Main\nApt 2', '1 Main <tag>', '1 Main "quote"', '1 Main 💍', '---', 'A'.repeat(251)]) {
    assert.ok(validatePaymentAddress({ ...address, address_1: badAddr }).address_1, `Expected reject address_1=${badAddr}`)
  }
  assert.deepEqual(validatePaymentAddress({ ...address, address_1: "123 Main St. #4B, Apt (2) & Suite: 5/6" }), {})
  assert.ok(validatePaymentEmail('a'.repeat(90) + '@example.test'))
  assert.ok(validatePaymentEmail('bad"quote@example.test'))
  assert.ok(validatePaymentEmail('bad💍@example.test'))
  assert.equal(PAYMENT_CONTACT_LIMITS.city, 100)
})

test('card v1 derives the hidden billing address, normalizes stable retry fields and excludes legacy requests',()=>{
  for (const provider of ['ocean_applepay','ocean_card','paypal_ppcp','klarna','afterpay'] as const) {
    const v = assertCardPaymentContact(input,provider)!
    assert.equal(v.email,'b@example.test')
    assert.equal(v.same_address,true)
    assert.equal(v.billing_address.address_1,'1 Main')
    assert.equal(v.billing_address.country_code,'us')
    assert.deepEqual(v.billing_address,v.shipping_address)
    assert.equal(assertCardPaymentContact({billing_address:{...address,email:input.email}},provider),undefined)
    assert.equal(assertCardPaymentContact({},provider),undefined)
    for (const change of [{email:'a@e.test,b@e.test'},{email:'a@example.test,b'},{email:'a..b@example.test'},
      {contact_version:'1'},{contact_version:null},{contact_version:undefined},{same_address:0},{same_address:false},
      {shipping_address:{...address,province:''}},{shipping_address:{...address,country_code:'CA',province:''}},
      {shipping_address:{...address,first_name:9}},{shipping_address:{...address,phone:' '}},
      {billing_address:{...address,email:'other@example.test'}},{billing_address:{...address,city:'Other'}},
      {shipping_address:{...address,ip:'127.0.0.1'}},{email:'x'.repeat(95)+'@test.org'}])
      assert.throws(()=>assertCardPaymentContact({...input,...change},provider),ContractValidationError)
  }
})

test('unified limits apply across all channels, with independent US installment billing and HK/AE optional postal',()=>{
  const ca = {...address,country_code:'ca',province:'ON',postal_code:'A1A 1A1'}
  for (const provider of ['paypal_ppcp','paypal_pay_in_4','ocean_card','ocean_applepay','klarna','afterpay'] as const) {
    for (const patch of [{postal_code:''},{postal_code:' --- '},{phone:'1'.repeat(51)},{address_1:'a'.repeat(251)},
      {address_2:'b'.repeat(201)},{first_name:'a'.repeat(51)},{province:'b'.repeat(101)},{city:'c'.repeat(101)}]) {
      assert.throws(()=>assertCardPaymentContact({...input,shipping_address:{...address,...patch}},provider))
      assert.throws(()=>assertCardPaymentContact({...input,same_address:false,billing_address:{...address,...patch}},provider))
    }
    const email = "o'neil" + 'a'.repeat(52) + '@' + 'b'.repeat(36) + '.test'
    assert.equal(email.length,100)
    assert.equal(assertCardPaymentContact({...input,email},provider)?.email,email)
    assert.throws(()=>assertCardPaymentContact({...input,email:'a'+email},provider))
    for (const country_code of ['HK','AE','IE'])
      assert.equal(assertCardPaymentContact({...input,shipping_address:{...address,country_code,province:'',postal_code:''},
        same_address:false,billing_address:address},provider)?.shipping_address.postal_code,'')
    assert.equal(assertCardPaymentContact({...input,shipping_address:ca,same_address:false,billing_address:address},provider)?.shipping_address.country_code,'ca')
  }
  assert.throws(()=>assertCardPaymentContact({...input,same_address:false,billing_address:ca},'klarna'))
})

test('v1 PayPal enforces US/CA postal codes, strips company, allows optional HK/AE postal, and historical reader preserves legacy rows',()=>{
  for (const provider of ['paypal_ppcp','paypal_pay_in_4'] as const) {
    for (const country_code of ['US','ca']) for (const postal_code of [undefined,'','  ']) {
      const missing = {...address,country_code,province:country_code==='ca'?'ON':'NY',postal_code}
      assert.throws(()=>assertCardPaymentContact({...input,shipping_address:missing},provider),
        (err: any) => err instanceof ContractValidationError && err.details?.field === 'shipping_address.postal_code')
      assert.throws(()=>assertCardPaymentContact({...input,same_address:false,billing_address:missing},provider),
        (err: any) => err instanceof ContractValidationError && err.details?.field === 'billing_address.postal_code')
    }
    const hk = {...address,country_code:'HK',province:'',postal_code:''}
    assert.equal(assertCardPaymentContact({...input,shipping_address:hk},provider)?.billing_address.postal_code,'')
    const intl = {...address,country_code:'DE',province:'',postal_code:'10115',company:'Studio GmbH',
      first_name:'Jürgen',last_name:'Müller',phone:'+49 30 12345678'}
    const parsed = assertCardPaymentContact({...input,shipping_address:intl},provider)!
    assert.equal(parsed.shipping_address.postal_code,'10115')
    assert.equal('company' in parsed.shipping_address,false)
    assert.throws(()=>assertCardPaymentContact({...input,shipping_address:{...intl,postal_code:'100\n01'}},provider),ContractValidationError)
    assert.throws(()=>assertCardPaymentContact({...input,shipping_address:{...intl,postal_code:'S-111.22/3'}},provider),ContractValidationError)
    assert.equal(assertCardPaymentContact({billing_address:{...address,postal_code:''}},provider),undefined)
  }
  // Historical frozen row with a pre-existing 6-digit phone remains readable for order history
  const stored = assertStoredCardPaymentContact({...input,shipping_address:{...address,phone:'123456'}},'ocean_card')!
  assert.equal(stored.shipping_address.phone,'123456')
})
