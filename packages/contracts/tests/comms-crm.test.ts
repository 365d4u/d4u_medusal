import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CommsSmsLogRoute,
  CommsTestSend,
  CrmSmsStatusWebhookSchema,
  SmsChannelRead,
  SmsChannelWrite,
  SmsRoutingPolicySchema,
} from '../src/comms'

test('CRM route badges restrict both field names and values to public enums', () => {
  const route = { via: 'crm_gateway', provider: 'zernio', primaryProvider: 'telnyx' }
  for (const fallbackReason of [undefined, 'provider_unavailable', 'SEND_TARGET_AMBIGUOUS'])
    assert.ok(CommsSmsLogRoute.safeParse({ ...route, fallbackReason }).success)
  for (const patch of [
    { channelAccountId: 'private' }, { token: 'secret' }, { provider: '+12125550123' },
    { primaryProvider: 'other' }, { fallbackReason: 'message body' }, { via: 'other' },
  ]) assert.equal(CommsSmsLogRoute.safeParse({ ...route, ...patch }).success, false)
})

test('Phase 1 defaults, HTTPS endpoints, optional credentials and strict route overrides', () => {
  const legacy = SmsChannelWrite.parse({ version: 1, provider_mode: 'telnyx' })
  assert.deepEqual(legacy.routing_policy, {
    default_provider: 'telnyx',
    default_channel_account_id: null,
    fallback_provider: null,
    fallback_channel_account_id: null,
    template_overrides: {},
  })
  assert.equal(legacy.zernio_api_base_url, 'https://api.zernio.com')
  const policy = {
    default_provider: 'zernio',
    fallback_provider: 'telnyx',
    template_overrides: {
      sms_order_shipped: { provider: 'telnyx', channel_account_id: 'abc', fallback_provider: null },
    },
  }
  const saved = SmsChannelWrite.parse({
    version: 0,
    provider_mode: 'crm_gateway',
    routing_policy: policy,
    crm_api_base_url: 'https://crm.example/api',
    crm_token_url: '',
    crm_bearer_token: '   ',
  })
  assert.equal(saved.crm_token_url, null)
  assert.equal(saved.crm_bearer_token, undefined)
  assert.deepEqual(saved.routing_policy.template_overrides, policy.template_overrides)
  for (const name of ['crm_api_base_url', 'crm_token_url', 'zernio_api_base_url'])
    for (const value of ['http://untrusted.test', 'https://user:pass@host.test', 'bad'])
      assert.equal(SmsChannelWrite.safeParse({ version: 0, [name]: value }).success, false)
  assert.throws(() => SmsRoutingPolicySchema.parse({ default_provider: 'twilio' }))
  assert.throws(() =>
    SmsRoutingPolicySchema.parse({ template_overrides: { sms: { provider: 'crm_gateway' } } }),
  )
  const oldRead = {
    version: 0,
    has_api_key: false,
    has_webhook_secret: false,
    api_key_masked: null,
    updated_at: null,
    updated_by: null,
  }
  assert.equal(SmsChannelRead.parse(oldRead).has_crm_webhook_secret, false)
  for (const key of ['crm_client_secret', 'crm_bearer_token', 'crm_webhook_secret', 'zernio_api_key']) {
    assert.throws(() => SmsChannelRead.parse({ ...oldRead, [key]: 'plaintext' }))
    assert.throws(() => SmsChannelWrite.parse({ version: 0, [key]: '••••1234' }))
  }
})
test('test provider override applies only to SMS', () => {
  const msg = {
    template_key: 'sms_order_shipped',
    provider_override: 'zernio',
    channel: 'sms',
    recipient: '2125550123',
  }
  assert.equal(CommsTestSend.parse(msg).dry_run, true)
  assert.throws(() => CommsTestSend.parse({ ...msg, provider_override: 'crm_gateway' }))
  assert.throws(() => CommsTestSend.parse({ ...msg, channel: 'email', recipient: 'me@example.test' }))
})
test('CRM events require the precise camelCase protocol and normalize phone numbers', () => {
  const base = { eventId: 'event', occurredAt: '2026-10-01T05:00:00+08:00', provider: 'zernio' }
  for (const eventType of ['sms.opt_in', 'sms.opt_out']) {
    const data = CrmSmsStatusWebhookSchema.parse({
      ...base,
      eventType,
      phone: '(212) 555-0123',
      keyword: 'STOP',
    })
    assert.ok('phone' in data && data.phone === '+12125550123')
  }
  const delivery = {
    ...base,
    eventType: 'sms.status',
    status: 'failed',
    toPhone: '+12125550123',
    sendCommandId: 'cmd',
    messageId: 'msg',
    idempotencyKey: 'medusa_comms:123:fb1',
    failureCode: null,
    failureMessage: null,
    optedOut: true,
  }
  assert.deepEqual(CrmSmsStatusWebhookSchema.parse(delivery), delivery)
  for (const patch of [
    { status: 'queued' },
    { event_type: 'sms.status' },
    { eventId: undefined },
    { occurredAt: 123 },
    { provider: 'crm_gateway' },
    { toPhone: 'invalid' },
    { sendCommandId: undefined },
  ])
    assert.throws(() => CrmSmsStatusWebhookSchema.parse({ ...delivery, ...patch }))
})
