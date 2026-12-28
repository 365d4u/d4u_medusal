import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assertCardOceanMode,
  assertCardPaymentContact,
  assertStoredCardPaymentContact,
  buildOrderNotificationConsentRecord,
  ContractValidationError,
  getPhoneCountryCallingCode,
  normalizePaymentPhoneToE164,
  ORDER_NOTIFICATION_CONSENT_COPY,
  ORDER_NOTIFICATION_CONSENT_COPY_VERSION,
  ORDER_NOTIFICATION_CONSENT_DISCLOSURE,
  parseAndNormalizePaymentPhone,
  parseOptionalOrderNotificationConsent,
  PAYMENT_CONTACT_LIMITS,
  validatePaymentAddress,
  validatePaymentEmail,
  validatePaymentPhone,
} from '../src'

const address = { first_name:'C',last_name:'Receiver',address_1:' 1 Main ',city:'Queens',province:'NY',
  country_code:'US',phone:'+13105552345',postal_code:'11101' }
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
  for (const [badPhone, cc] of [
    ['123', 'US'],
    ['123456', 'US'],
    ['5552345', 'US'],
    ['123-456-7890', 'US'],
    ['012-345-6789', 'US'],
    ['000-000-0000', 'US'],
    ['222-222-2222', 'US'],
    ['(310) 555-0199', 'US'],
    ['(212) 555-0142', 'US'],
    ['(310) 555-2345 ext. 12', 'US'],
    ['310-555-2345 x42', 'US'],
    ['310-555-2345;12', 'US'],
    ['abc', 'US'],
    ['---', 'US'],
    ['3105552345 💍', 'US'],
    ['+1 212 CALLNOW', 'US'],
    ['07911 123', 'GB'],
    ['0412 345', 'AU'],
    ['3105552345', ''],
    ['1'.repeat(21), 'US'],
    ['1'.repeat(51), 'US'],
  ] as const) {
    assert.ok(validatePaymentPhone(badPhone, cc), `Expected reject phone=${badPhone} cc=${cc}`)
    assert.equal(normalizePaymentPhoneToE164(badPhone, cc), null, `Expected null E.164 for phone=${badPhone} cc=${cc}`)
  }
  for (const [goodPhone, cc, expectedE164] of [
    ['(310) 555-2345', 'US', '+13105552345'],
    ['3105552345', 'US', '+13105552345'],
    ['+1 310 555 2345', 'US', '+13105552345'],
    ['(416) 555-2345', 'CA', '+14165552345'],
    ['07911 123456', 'GB', '+447911123456'],
    ['+44 7911 123456', 'US', '+447911123456'],
    ['0412 345 678', 'AU', '+61412345678'],
    ['+61 412 345 678', 'AU', '+61412345678'],
    ['9123 4567', 'SG', '+6591234567'],
    ['9123 4567', 'HK', '+85291234567'],
    ['0151 23456789', 'DE', '+4915123456789'],
    ['+86 138 0013 8000', 'CN', '+8613800138000'],
  ] as const) {
    assert.equal(validatePaymentPhone(goodPhone, cc), null, `Expected accept phone=${goodPhone} cc=${cc}`)
    assert.equal(normalizePaymentPhoneToE164(goodPhone, cc), expectedE164, `Expected E.164=${expectedE164} for phone=${goodPhone}`)
  }
  assert.equal(getPhoneCountryCallingCode('US'), '1')
  assert.equal(getPhoneCountryCallingCode('GB'), '44')
  assert.equal(getPhoneCountryCallingCode('AU'), '61')
  assert.equal(getPhoneCountryCallingCode('ZZ'), null)
  const ukParsed = parseAndNormalizePaymentPhone('07911 123456', 'GB')
  assert.equal(ukParsed.ok, true)
  if (ukParsed.ok) assert.equal(ukParsed.value.e164, '+447911123456')
  const normalizedContact = assertCardPaymentContact(
    { ...input, shipping_address: { ...address, phone: '(310) 555-2345' } },
    'ocean_card'
  )!
  assert.equal(normalizedContact.shipping_address.phone, '+13105552345')
  assert.equal(normalizedContact.billing_address.phone, '+13105552345')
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
    assert.equal(parsed.shipping_address.phone,'+493012345678')
    assert.equal('company' in parsed.shipping_address,false)
    assert.throws(()=>assertCardPaymentContact({...input,shipping_address:{...intl,postal_code:'100\n01'}},provider),ContractValidationError)
    assert.throws(()=>assertCardPaymentContact({...input,shipping_address:{...intl,postal_code:'S-111.22/3'}},provider),ContractValidationError)
    assert.equal(assertCardPaymentContact({billing_address:{...address,postal_code:''}},provider),undefined)
  }
  // Historical frozen row with a pre-existing 6-digit phone remains readable for order history
  const stored = assertStoredCardPaymentContact({...input,shipping_address:{...address,phone:'123456'}},'ocean_card')!
  assert.equal(stored.shipping_address.phone,'123456')
})

test('order notification consent constants, optional boolean validation and record builder do not alter contact shape', () => {
  assert.equal(ORDER_NOTIFICATION_CONSENT_COPY_VERSION, '2026-12-28')
  assert.equal(ORDER_NOTIFICATION_CONSENT_COPY, 'Send me order, design & shipping updates by email and SMS.')
  assert.equal(ORDER_NOTIFICATION_CONSENT_DISCLOSURE, 'Msg & data rates may apply. Reply STOP to opt out, HELP for help.')
  assert.equal(parseOptionalOrderNotificationConsent(undefined), undefined)
  assert.equal(parseOptionalOrderNotificationConsent(true), true)
  assert.equal(parseOptionalOrderNotificationConsent(false), false)
  assert.throws(() => parseOptionalOrderNotificationConsent('true'), ContractValidationError)
  const granted = buildOrderNotificationConsentRecord(true, { consentedAt: '2026-12-28T00:00:00.000Z', sourcePath: '/checkout' })
  assert.deepEqual(granted, {
    granted: true,
    channels: ['email', 'sms'],
    consented_at: '2026-12-28T00:00:00.000Z',
    copy_version: '2026-12-28',
    source_path: '/checkout',
  })
  const declined = buildOrderNotificationConsentRecord(false, { sourcePath: '/pay' })
  assert.equal(declined.granted, false)
  assert.equal(declined.consented_at, null)
  assert.equal(declined.copy_version, '2026-12-28')
  assert.equal(declined.source_path, '/pay')
  const withConsent = assertCardPaymentContact({ ...input, order_notification_consent: true }, 'ocean_card')!
  const withoutConsent = assertCardPaymentContact({ ...input, order_notification_consent: false }, 'ocean_card')!
  const omitted = assertCardPaymentContact(input, 'ocean_card')!
  assert.deepEqual(withConsent, omitted)
  assert.deepEqual(withoutConsent, omitted)
  assert.throws(() => assertCardPaymentContact({ ...input, order_notification_consent: 'yes' }, 'ocean_card'), ContractValidationError)
})
