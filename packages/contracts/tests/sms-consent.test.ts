import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  normalizeSmsConsentPhone, validateSmsConsentSubmission, SMS_CONSENT_COPY_VERSION,
  SMS_CONSENT_ORDER_SUPPORT_COPY, SMS_CONSENT_CARRIER_DISCLOSURE, SMS_CONSENT_OPTIONAL_DISCLAIMER,
  SMS_CONSENT_TERMS_COPY, SMS_CONSENT_SUCCESS_WITH_SMS, SMS_CONSENT_SUCCESS_WITHOUT_SMS,
  SMS_CONSENT_ERRORS, SMS_CONSENT_PHONE_REQUIRED_MESSAGE,
} from '../src'

const form = { first_name: ' Ana ', last_name: " O'Neil ", email: ' Ana@Example.TEST ', terms_accepted: true }

function valid(fields = {}) {
  const result = validateSmsConsentSubmission({ ...form, ...fields })
  assert(result.ok && !result.honeypot)
  return result.value
}

function rejects(fields: object, code = 'INVALID_BODY', expectedMessage?: string) {
  const result = validateSmsConsentSubmission({ ...form, ...fields })
  assert(!result.ok)
  assert.equal(result.code, code)
  if (expectedMessage !== undefined) assert.equal(result.message, expectedMessage)
}

test('the 2026-12-20 order and support disclosure and success messages are literal', () => {
  assert.equal(SMS_CONSENT_COPY_VERSION, '2026-12-20')
  assert.equal(SMS_CONSENT_ORDER_SUPPORT_COPY, 'I agree to receive SMS messages from 365D4U regarding my custom jewelry orders, design updates, shipping notifications, and customer support.')
  assert.equal(SMS_CONSENT_CARRIER_DISCLOSURE, 'Message frequency varies. Msg & data rates may apply. Reply STOP to opt out. Reply HELP for help.')
  assert.equal(SMS_CONSENT_OPTIONAL_DISCLAIMER, 'SMS consent is optional and is not a condition of purchase or service. You may submit this form without providing a phone number or agreeing to receive text messages.')
  assert.equal(SMS_CONSENT_TERMS_COPY, 'By submitting this form, you agree to our Terms of Service and acknowledge our Privacy Policy.')
  assert.equal(SMS_CONSENT_SUCCESS_WITH_SMS, 'Thank you. Your contact details and SMS consent have been saved.')
  assert.equal(SMS_CONSENT_SUCCESS_WITHOUT_SMS, 'Thank you. Your contact details have been saved without SMS consent.')
  assert.equal(SMS_CONSENT_PHONE_REQUIRED_MESSAGE, 'Please enter a valid phone number to receive SMS updates.')
})

test('phone normalization enforces raw length, a single leading plus and 7 to 15 digits', () => {
  assert.equal(normalizeSmsConsentPhone(' +1 (212) 555-0142 '), '+12125550142')
  assert.equal(normalizeSmsConsentPhone(' +1\t(212) 555-0142 '), '+12125550142')
  assert.equal(normalizeSmsConsentPhone('123-4567'), '1234567')
  assert.equal(normalizeSmsConsentPhone('+123456789012345'), '+123456789012345')
  assert.equal(normalizeSmsConsentPhone(' '.repeat(25) + '1234567'), '1234567')
  for (const phone of [1234567, '123456', '+1234567890123456', '1234567+', '++1234567', '12+34567',
    '12+34+567', '123+4567890', '212abc5550142', '+1 212 555 0142 ext 9', ' '.repeat(26) + '1234567', 'abcdefg', '1234567\0']) {
    assert.equal(normalizeSmsConsentPhone(phone), null)
    rejects({ phone, sms_consent: false }, 'INVALID_PHONE', SMS_CONSENT_ERRORS.INVALID_PHONE)
    rejects({ phone, sms_consent: true }, 'INVALID_PHONE', SMS_CONSENT_PHONE_REQUIRED_MESSAGE)
  }
})

test('first_name, last_name, and email are required and names are trimmed and measured in Unicode code points', () => {
  for (const key of ['first_name', 'last_name', 'email']) {
    for (const value of [null, undefined, '', '   ']) rejects({ [key]: value }, 'MISSING_REQUIRED_FIELDS')
  }
  const long = '𠮷'.repeat(100)
  assert.equal(valid({ first_name: ' ' + long }).first_name, long)
  for (const value of [long + 'a', 'a<', 'b>', 'a\nb', 'A\u0081', 'ab\t', true, {}]) {
    rejects({ first_name: value })
    rejects({ last_name: value })
  }
})

test('email-only submission without phone or SMS consent succeeds and omitted terms_accepted defaults to true', () => {
  assert.deepEqual(valid(), {
    first_name: 'Ana', last_name: "O'Neil", phone: null, phone_normalized: null,
    email: 'ana@example.test', sms_consent: false, terms_accepted: true, source_url: '/sms-consent',
  })
  for (const phone of [undefined, null, '', '   ']) {
    const out = valid({ phone, sms_consent: false })
    assert.equal(out.phone, null)
    assert.equal(out.phone_normalized, null)
    assert.equal(out.sms_consent, false)
  }
  const omittedTerms = validateSmsConsentSubmission({
    first_name: 'Ana', last_name: "O'Neil", email: 'ana@example.test',
  })
  assert(omittedTerms.ok && !omittedTerms.honeypot)
  assert.equal(omittedTerms.value.terms_accepted, true)
  for (const value of [null, 1, 'true', false]) rejects({ terms_accepted: value }, 'TERMS_REQUIRED')
  for (const value of [1, 0, 'false', null]) rejects({ sms_consent: value })
})

test('SMS opt-in requires a valid phone number while non-SMS optional phone still validates format when provided', () => {
  for (const phone of [undefined, null, '', '   ', '123', 'abcdefg', 1234567]) {
    rejects({ sms_consent: true, phone }, 'INVALID_PHONE', SMS_CONSENT_PHONE_REQUIRED_MESSAGE)
  }
  const optedIn = valid({ sms_consent: true, phone: ' +1 (212) 555-0142 ', sms_form_version: '2026-12-20' })
  assert.deepEqual(optedIn, {
    first_name: 'Ana', last_name: "O'Neil", phone: '+1 (212) 555-0142', phone_normalized: '+12125550142',
    email: 'ana@example.test', sms_consent: true, terms_accepted: true, source_url: '/sms-consent',
  })
  const optionalPhone = valid({ sms_consent: false, phone: ' +1 (212) 555-0142 ' })
  assert.equal(optionalPhone.phone, '+1 (212) 555-0142')
  assert.equal(optionalPhone.phone_normalized, '+12125550142')
  assert.equal(optionalPhone.sms_consent, false)
  rejects({ sms_consent: false, phone: '123' }, 'INVALID_PHONE', SMS_CONSENT_ERRORS.INVALID_PHONE)
})

test('email is required, normalized and limited to 190 characters', () => {
  assert.equal(valid({ email: ' A+B@Example.TEST ' }).email, 'a+b@example.test')
  const max = 'x'.repeat(64) + '@' + 'a'.repeat(62) + '.' + 'b'.repeat(62)
  assert.equal(valid({ email: max }).email, max)
  for (const email of [42, max + 'a', 'invalid', 'a@@b.co', 'a..b@test.com', 'a@-test.com', 'a@b', 'a@b..co', 'hi @a.co'])
    rejects({ email }, 'INVALID_EMAIL')
})

test('unknown fields and client-provided evidence are rejected, even on decoy requests', () => {
  for (const field of ['marketing_sms_consent', 'consent_copy', 'phone_normalized', 'id', 'ip_address', '__proto__', 'other'])
    rejects({ [field]: 'unused', company: 'bot' })
  for (const body of [null, 'form', [], 1]) assert.equal(validateSmsConsentSubmission(body).ok, false)
  for (const sms_form_version of [null, 123, '', '2026-12-18']) rejects({ sms_form_version })
})

test('only HTTPS URLs or site paths survive, with all query strings and fragments removed', () => {
  assert.equal(valid({ source_url: '/sms-consent?token=abc&email=x#secret' }).source_url, '/sms-consent')
  assert.equal(valid({ source_url: 'https://shop.test/sms?phone=abcd#key' }).source_url, 'https://shop.test/sms')
  assert.equal(valid({ source_url: '/' + 'p'.repeat(499) }).source_url.length, 500)
  for (const source_url of [false, null, '', 'http://shop.test', '//other.test', '/\\other.test', 'https:///missing',
    'https://user:pass@shop.test', 'javascript:alert(1)', '/..//host', '/%2fhost', '/' + 'x'.repeat(500)])
    rejects({ source_url })
})

test('a populated honeypot short-circuits contact validation without exposing its value', () => {
  assert.deepEqual(validateSmsConsentSubmission({ company: ' x ', sms_consent: true }),
    { ok: true, honeypot: true, sms_consent: true })
  assert.deepEqual(validateSmsConsentSubmission({ company: 'bot', sms_consent: 'on' }),
    { ok: true, honeypot: true, sms_consent: true })
  assert.deepEqual(validateSmsConsentSubmission({ company: 'x'.repeat(200) }),
    { ok: true, honeypot: true, sms_consent: false })
  assert.deepEqual(valid({ company: '  ' }), valid())
  for (const company of ['x'.repeat(201), false, null]) rejects({ company })
})
