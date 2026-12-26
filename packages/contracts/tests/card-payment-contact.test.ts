import test from 'node:test'
import assert from 'node:assert/strict'
import { assertCardOceanMode, assertCardPaymentContact, ContractValidationError } from '../src'

const address = { first_name:'C',last_name:'Receiver',address_1:' 1 Main ',city:'Queens',province:'NY',
  country_code:'US',phone:'123456',postal_code:'11101' }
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

test('Ocean preserves international names and apostrophes but rejects symbol-only billing text', () => {
  const shipping_address = { ...address, first_name: '陈', last_name: "O'Brien" }
  const contact = assertCardPaymentContact({ ...input, shipping_address }, 'ocean_card')!
  assert.equal(contact.billing_address.first_name, '陈')
  assert.equal(contact.billing_address.last_name, "O'Brien")
  for (const key of ['first_name', 'last_name', 'address_1', 'phone']) {
    for (const value of ["'''", '—+♥']) {
      assert.throws(() => assertCardPaymentContact({
        ...input, shipping_address: { ...address, [key]: value },
      }, 'ocean_card'), ContractValidationError)
    }
  }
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
      {shipping_address:{...address,ip:'127.0.0.1'}},{email:'x'.repeat(246)+'@test.org'}])
      assert.throws(()=>assertCardPaymentContact({...input,...change},provider),ContractValidationError)
  }
})

test('limits apply to each Ocean address, with independent US installment billing',()=>{
  const ca = {...address,country_code:'ca',province:'ON',postal_code:'A1A 1A1'}
  for (const provider of ['ocean_card','ocean_applepay','klarna','afterpay'] as const) {
    for (const patch of [{postal_code:''},{postal_code:' --- '},{phone:'1'.repeat(51)},{address_1:'a'.repeat(499),address_2:'X'},
      {first_name:'a'.repeat(51)},{province:'b'.repeat(101)},{city:'c'.repeat(501)}]) {
      assert.throws(()=>assertCardPaymentContact({...input,shipping_address:{...address,...patch}},provider))
      assert.throws(()=>assertCardPaymentContact({...input,same_address:false,billing_address:{...address,...patch}},provider))
    }
    const email = "o'neil" + 'a'.repeat(52) + '@' + 'b'.repeat(36) + '.test'
    assert.equal(email.length,100)
    assert.equal(assertCardPaymentContact({...input,email},provider)?.email,email)
    assert.throws(()=>assertCardPaymentContact({...input,email:'a'+email},provider))
    for (const country_code of ['HK','AE'])
      assert.equal(assertCardPaymentContact({...input,shipping_address:{...address,country_code,postal_code:''},
        same_address:false,billing_address:address},provider)?.shipping_address.postal_code,'')
    assert.equal(assertCardPaymentContact({...input,shipping_address:ca,same_address:false,billing_address:address},provider)?.shipping_address.country_code,'ca')
  }
  assert.throws(()=>assertCardPaymentContact({...input,same_address:false,billing_address:ca},'klarna'))
})

test('v1 PayPal requires US and Canadian postal codes on both addresses and keeps other markets optional',()=>{
  for (const provider of ['paypal_ppcp','paypal_pay_in_4'] as const) {
    for (const country_code of ['US','ca']) for (const postal_code of [undefined,'','  ']) {
      const missing = {...address,country_code,province:country_code==='ca'?'ON':'NY',postal_code}
      assert.throws(()=>assertCardPaymentContact({...input,shipping_address:missing},provider),/shipping_address\.postal_code/)
      assert.throws(()=>assertCardPaymentContact({...input,same_address:false,billing_address:missing},provider),/billing_address\.postal_code/)
    }
    const hk = {...address,country_code:'HK',province:'',postal_code:''}
    assert.equal(assertCardPaymentContact({...input,shipping_address:hk},provider)?.billing_address.postal_code,'')
    const intl = {...address,country_code:'DE',province:'',postal_code:'S-111.22/3',company:'Studio GmbH',
      first_name:'A'.repeat(120),last_name:'B'.repeat(120),phone:'1'.repeat(80)}
    const parsed = assertCardPaymentContact({...input,shipping_address:intl},provider)!
    assert.equal(parsed.shipping_address.postal_code,'S-111.22/3')
    assert.equal(parsed.shipping_address.first_name.length,120)
    assert.equal('company' in parsed.shipping_address,false)
    assert.throws(()=>assertCardPaymentContact({...input,shipping_address:{...intl,postal_code:'100\n01'}},provider),ContractValidationError)
    assert.equal(assertCardPaymentContact({billing_address:{...address,postal_code:''}},provider),undefined)
  }
})
