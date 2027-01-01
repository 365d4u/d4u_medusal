import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CONTACT_SURFACE_CHANNELS, DEFAULT_CONTACT_CHANNELS_SETTINGS, STAFF_PERMISSION_CODES, contactSocialUrl, contactWhatsAppUrl,
  formatContactPhoneDisplay, isContactEmail, isContactNumberId, normalizeContactPhone,
  validateContactChannelsSettings, type ContactChannelsPrivateSettings,
} from '../src'

const defaults = () => structuredClone(DEFAULT_CONTACT_CHANNELS_SETTINGS)

test('storefront defaults are valid, canonical and independent of the returned settings', () => {
  assert.ok(STAFF_PERMISSION_CODES.includes('contact-channels-edit'))
  const settings = validateContactChannelsSettings(defaults())
  assert.deepEqual(settings, defaults())
  assert.equal(settings.sms.public_label, 'iMessage')
  assert.equal(settings.sms.pool.enabled, false)
  assert.equal(settings.sms.pool.numbers[0].phone, '+19298727151')
  assert.equal(settings.whatsapp.pool.numbers[0].phone, '+16173097363')
  assert.equal(settings.whatsapp.greeting, '')
  assert.equal(settings.phone.display, '+1 (617) 309-7891')
  assert.equal(settings.email.address, 'support@365d4u.com')
  assert.equal(settings.support.hours_detail, 'Monday–Sunday, 24 hours a day.')
  assert.deepEqual(settings.surfaces.quick, ['live_chat', 'sms', 'whatsapp', 'phone', 'email'])
  assert.deepEqual(settings.surfaces.header, ['email', 'sms', 'phone'])
  assert.deepEqual(settings.surfaces.contact, ['live_chat', 'sms', 'whatsapp', 'phone', 'email', 'instagram'])
  settings.surfaces.quick.reverse()
  assert.equal(defaults().surfaces.quick[0], 'live_chat')
})

test('quick email and header WhatsApp are opt-in and preserve the published order', () => {
  assert.deepEqual(CONTACT_SURFACE_CHANNELS.quick, ['live_chat', 'sms', 'whatsapp', 'phone', 'email'])
  assert.deepEqual(CONTACT_SURFACE_CHANNELS.header, ['email', 'sms', 'phone', 'whatsapp'])
  const settings = defaults()
  settings.surfaces.quick = ['phone', 'sms', 'live_chat']
  settings.surfaces.header = ['sms', 'email']
  assert.deepEqual(validateContactChannelsSettings(settings), settings)

  settings.surfaces.quick = ['phone', 'email', 'sms', 'live_chat', 'whatsapp']
  settings.surfaces.header = ['whatsapp', 'sms', 'phone', 'email']
  assert.deepEqual(validateContactChannelsSettings(settings), settings)
  settings.email.visible = false
  settings.whatsapp.visible = false
  assert.deepEqual(validateContactChannelsSettings(settings), settings)
  settings.whatsapp.visible = true
  settings.whatsapp.pool.enabled = false
  assert.deepEqual(validateContactChannelsSettings(settings), settings)
})

test('opaque IDs, E.164, US display formatting, a single mailbox and encoded greeting', () => {
  for (const id of ['sms_2', 'wa-1', 'a'.repeat(32)]) assert.ok(isContactNumberId(id))
  for (const id of ['A', 'first last', 'a'.repeat(33), '', null, 1, '\n1']) assert.ok(!isContactNumberId(id))
  assert.equal(normalizeContactPhone(' +1 (617) 309-7363 '), '+16173097363')
  assert.equal(formatContactPhoneDisplay('+16173097363'), '+1 (617) 309-7363')
  assert.equal(formatContactPhoneDisplay('+447911123456'), '+447911123456')
  for (const bad of ['+123456', '+01234567', '12345678', '+1234567\n', '+12345678?body=a', '+1234567891234567', true])
    assert.equal(normalizeContactPhone(bad), null)
  assert.ok(isContactEmail('help.desk+quotes@inbox.example.com'))
  for (const bad of ['a@b', 'a..b@test.com', 'a@b..com', '.a@b.com', 'A <a@b.com>', 'a@b.com?cc=b',
    'a@b.com\n', 'a@b.com,c@d.org', 'a@-b.com', 'a%0d@b.com', 'mailto:a@b.com', '@b.com', 'a@b.com@evil.com'])
    assert.equal(isContactEmail(bad), false, bad)
  assert.equal(contactWhatsAppUrl('+1 (617) 309-7363'), 'https://wa.me/16173097363')
  assert.equal(contactWhatsAppUrl('+16173097363', 'Hi & #?'), 'https://wa.me/16173097363?text=Hi%20%26%20%23%3F')
  assert.throws(() => contactWhatsAppUrl('+123', 'text'))
  assert.throws(() => contactWhatsAppUrl('+16173097363', 'a'.repeat(241)))
})

test('social destinations are built only from service-specific handles and page paths', () => {
  const urls = {
    instagram: 'https://www.instagram.com/365d4u/',
    tiktok: 'https://www.tiktok.com/@custom365d',
    facebook: 'https://www.facebook.com/p/Custom365d-100085503407078/',
    youtube: 'https://www.youtube.com/@custom365d',
  }
  for (const network of Object.keys(urls) as (keyof typeof urls)[]) {
    assert.equal(contactSocialUrl(network, defaults().social[network].handle), urls[network])
    for (const bad of ['https://user:pass@evil.test', 'javascript:alert(1)', '//evil.test', '@alice?url=x',
      'redirect', 'l.php', 'l.php?u=https://evil.test', '@a%2fb', 'p/../login', '@a#b', '@a\nb', '@@name'])
      assert.equal(contactSocialUrl(network, bad), null)
  }
})

test('normalization preserves order and custom display, and rejects unsafe or ambiguous documents', () => {
  const valid = defaults()
  valid.whatsapp.pool.numbers = Array.from({ length: 10 }, (_, index) => ({
    id: 'id_' + index, enabled: index !== 0, label: 'A'.repeat(60), display: 'B'.repeat(40),
    phone: '+44 7911 12345' + index,
  }))
  valid.whatsapp.pool.cookie_days = 365
  valid.whatsapp.greeting = 'G'.repeat(240)
  const saved = validateContactChannelsSettings(valid)
  assert.equal(saved.whatsapp.pool.numbers[0].phone, '+447911123450')
  assert.equal(saved.whatsapp.pool.numbers[9].display, 'B'.repeat(40))
  assert.equal(saved.whatsapp.pool.numbers[9].label?.length, 60)
  const invalid: Array<(v: any) => unknown> = [
    v => v.schema_version = 2, v => v.internal = {}, v => v.crisp.website_id = 'other',
    v => v.sms.visible = 'true', v => v.phone.visible = 1, v => v.social.tiktok.visible = null,
    v => v.sms.greeting = '', v => v.email.address = 'a@b.com?cc=b',
    v => v.email.public_label = '<img>', v => v.support.response_time = 'javascript:alert(1)',
    v => v.support.hours_label = 'x\n', v => v.phone.phone = '555', v => v.phone.display = 12,
    v => v.social.facebook.handle = 'redirect', v => v.social.instagram.url = 'https://evil.test',
    v => v.whatsapp.greeting = 'a'.repeat(241), v => v.whatsapp.greeting = 'Hi\x00',
    v => v.sms.pool.cookie_days = '10', v => v.sms.pool.cookie_days = 0,
    v => v.whatsapp.pool.cookie_days = 366, v => v.whatsapp.pool.cookie_days = 1.5,
    v => v.sms.pool.numbers[0].label = 'a'.repeat(61), v => v.sms.pool.numbers[0].id = 'BAD',
    v => v.sms.pool.numbers[0].display = 'a'.repeat(41), v => v.sms.pool.numbers[0].enabled = 0,
    v => v.sms.pool.numbers[0].private = true, v => v.sms.pool.enabled = null,
    v => v.whatsapp.pool.numbers = Array(11).fill(v.whatsapp.pool.numbers[0]),
    v => v.sms.pool.numbers.push({ ...v.sms.pool.numbers[0], phone: '+12345678' }),
    v => v.whatsapp.pool.numbers.push({ ...v.whatsapp.pool.numbers[0], id: 'a', phone: '+1(617)3097363' }),
    v => v.surfaces.header.push('live_chat'), v => v.surfaces.quick.push('sms'),
    v => v.surfaces.quick = ['email', 'sms', 'email'], v => v.surfaces.header = ['whatsapp', 'whatsapp'],
    v => v.surfaces.footer_social = ['sms'], v => v.surfaces.contact = ['live_chat', 'instagram'],
    v => v.surfaces.floating_enabled = 'yes', v => delete v.support,
  ]
  for (const mutate of invalid) {
    const input = defaults()
    mutate(input)
    assert.throws(() => validateContactChannelsSettings(input), String(mutate))
  }
})

test('at least one reachable non-chat method must be on the contact page', () => {
  const input: ContactChannelsPrivateSettings = defaults()
  input.surfaces.contact = ['sms']
  input.sms.pool.numbers = []
  assert.doesNotThrow(() => validateContactChannelsSettings(input)) // approved primary mode
  input.sms.pool.enabled = true
  assert.throws(() => validateContactChannelsSettings(input), /enabled number/)
  input.sms.visible = false
  assert.throws(() => validateContactChannelsSettings(input), /direct channel/)
  input.surfaces.contact = ['whatsapp']
  input.whatsapp.pool.enabled = false
  assert.throws(() => validateContactChannelsSettings(input), /direct channel/)
  input.surfaces.contact = ['email']
  assert.doesNotThrow(() => validateContactChannelsSettings(input))
})
