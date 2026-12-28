import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  analyzeSmsText as analyze,
  InternalRecipients,
  SmsChannelWrite,
  SmsChannelRead,
  SmsPhone,
  CommsTestSend,
} from '../src/comms'

test('GSM septets, ESC and Unicode units use concatenated limits', () => {
  for (const [s, n] of [
    ['', 0],
    ['A'.repeat(160), 1],
    ['A'.repeat(161), 2],
    ['^'.repeat(80), 1],
    ['€'.repeat(81), 2],
    ['a'.repeat(306), 2],
    ['a'.repeat(307), 3],
    ['中'.repeat(70), 1],
    ['中'.repeat(71), 2],
    ['中'.repeat(134), 2],
    ['🌷'.repeat(35), 1],
    ['🌷'.repeat(36), 2],
  ] as const)
    assert.equal(analyze(s).segment_count, n)
  assert.equal(analyze('a^€').encoding, 'GSM-7')
  assert.equal(analyze('A🌷').units, 3)
  assert.equal(analyze('A🌷').character_count, 2)
  assert.equal(analyze('中').encoding, 'UCS-2')
  for (const [char, max] of [
    ['x', 1530],
    ['语', 670],
  ] as const) {
    assert.deepEqual(analyze(char.repeat(max)).errors, [])
    assert.deepEqual(analyze(char.repeat(max + 1)).errors, ['too_many_segments'])
  }
})
test('embedded telephone numbers and exact approved hostnames', () => {
  for (const s of [
    '+1 212-555-0187',
    '(212) 555-0199',
    '555.0100',
    '5550100',
    '１２３４５６７',
    '1212\u200b5550199',
  ])
    assert.deepEqual(analyze(s).errors, ['embedded_phone_not_allowed'])
  assert.deepEqual(
    analyze('Order #123456. https://www.365d4u.com/track?a=b 365d4u.com s.365d4u.com/x').warnings,
    [],
  )
  for (const s of [
    'https://365d4u.com.evil.test',
    'https://365d4u.com/track,https://evil.test',
    'evil.test',
    'https://365d4u.com@evil.test',
    'http://127.0.0.1/',
  ]) {
    assert.deepEqual(analyze(s).warnings, ['unapproved_link_host'])
  }
  assert.deepEqual(analyze('https://ok.test', { allowed_link_hosts: ['ok.test'] }).warnings, [])
})
test('strict input, masked reads, recipient defaults and phone normalization', () => {
  const matrix = {
    payment_internal: {},
    invoice_copy: {},
    payment_hold: {},
    klarna_alert: { test: 'a@x.com, b@y.com', production: '' },
  }
  assert.deepEqual(InternalRecipients.parse(matrix).klarna_alert, { production: [], test: ['a@x.com', 'b@y.com'] })
  assert.throws(() => InternalRecipients.parse({ ...matrix, payment_hold: { test: ['bad'] } }))
  assert.equal(SmsPhone.parse('(212) 555-0123'), '+12125550123')
  assert.equal(SmsChannelWrite.parse({ version: 0 }).us_ca_only, true)
  assert.throws(() => SmsChannelWrite.parse({ version: 0, from_number: '123' }))
  assert.throws(() =>
    SmsChannelRead.parse({
      version: 1,
      api_key: 'never',
      has_api_key: true,
      has_webhook_secret: false,
      api_key_masked: '••••test',
      updated_at: null,
      updated_by: null,
    }),
  )
  assert.throws(() => CommsTestSend.parse({ channel: 'sms', recipient: 'no@x.test', template_key: 'test' }))
})
