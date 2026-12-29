import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { SmsChannelConfig } from '../src/shared/contracts/comms'
import { resolveSmsRoute } from '../src/lib/comms/sms/routing'
import { CrmGatewaySmsAdapter, ZernioSmsAdapter } from '../src/lib/comms/sms/adapters'
import { verifyCrmSignature } from '../src/lib/comms/sms/crm-status'

const config = {
  ...SmsChannelConfig.parse({
    crm_api_base_url: 'https://crm.example/api/',
    zernio_account_id: 'direct',
    routing_policy: {
      default_channel_account_id: 'a',
      fallback_provider: 'zernio',
      fallback_channel_account_id: 'b',
      template_overrides: {
        sms_order_shipped: {
          provider: 'zernio',
          channel_account_id: 'c',
          fallback_provider: 'telnyx',
          fallback_channel_account_id: 'd',
        },
        support: { provider: 'telnyx', fallback_provider: null },
        other: { provider: 'zernio' },
      },
    },
  }),
  crm_bearer_token: 'static-bearer',
  zernio_api_key: 'direct-key',
}
const message = {
  id: randomUUID(),
  to: '+12125550123',
  text: 'Hello',
  templateKey: 'sms_order_shipped',
  orderNo: 'O-1',
}

test('route precedence, account separation, single-provider probes and opt-in fallback', () => {
  assert.deepEqual(resolveSmsRoute('default', SmsChannelConfig.parse({})), [{ provider: 'telnyx' }])
  assert.deepEqual(resolveSmsRoute('default', config), [
    { provider: 'telnyx', channelAccountId: 'a' },
    { provider: 'zernio', channelAccountId: 'b' },
  ])
  assert.deepEqual(resolveSmsRoute(message.templateKey, config), [
    { provider: 'zernio', channelAccountId: 'c' },
    { provider: 'telnyx', channelAccountId: 'd' },
  ])
  assert.deepEqual(resolveSmsRoute(message.templateKey, config, 'telnyx'), [
    { provider: 'telnyx', channelAccountId: 'd' },
  ])
  assert.deepEqual(resolveSmsRoute('support', config), [{ provider: 'telnyx' }])
  assert.deepEqual(resolveSmsRoute('other', config), [{ provider: 'zernio' }])
})

test('OAuth2 single flight, refresh 60 seconds before expiry, credential rotation and exact POST', async (t) => {
  const oauth = {
    ...config,
    crm_api_base_url: 'https://crm.365d4u.com/',
    crm_token_url: 'https://auth.example/token',
    crm_client_id: 'client',
    crm_client_secret: 'client-secret',
  }
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const tokens: URLSearchParams[] = [],
    sends: RequestInit[] = []
  const request: typeof fetch = async (url, init) => {
    if (url === oauth.crm_token_url) {
      tokens.push(init?.body as URLSearchParams)
      return Response.json({ access_token: 'access-' + tokens.length, expires_in: 120 })
    }
    assert.equal(url, 'https://crm.365d4u.com/open-api/v1/sms/messages')
    sends.push(init!)
    return Response.json({ messageId: 'msg', sendCommandId: 'cmd' }, { status: 202 })
  }
  const send = () => new CrmGatewaySmsAdapter(oauth, request).send(message)
  const [result] = await Promise.all([send(), send()])
  assert.deepEqual(result, { messageId: 'msg', sendCommandId: 'cmd' })
  assert.equal(tokens[0].size, 5)
  assert.deepEqual(Object.fromEntries(tokens[0]), {
    grant_type: 'client_credentials',
    client_id: 'client',
    client_secret: 'client-secret',
    resource: 'https://crm.365d4u.com/open-api',
    scope: 'message:send message:read',
  })
  assert.equal(sends[0].method, 'POST')
  assert.deepEqual(sends[0].headers, {
    Authorization: 'Bearer access-1',
    'Content-Type': 'application/json',
    'Idempotency-Key': 'medusa_comms:' + message.id,
  })
  assert.deepEqual(JSON.parse(String(sends[0].body)), {
    toPhone: message.to,
    provider: 'zernio',
    channelAccountId: 'c',
    body: 'Hello',
    purpose: 'automated',
    orderNo: 'O-1',
    notificationType: message.templateKey,
  })
  now += 59999
  await send()
  assert.equal(tokens.length, 1)
  now++
  await send()
  assert.equal(tokens.length, 2)
  oauth.crm_client_secret = 'rotated-secret'
  await send()
  assert.equal(tokens.length, 3)
  assert.equal(tokens[2].get('client_secret'), 'rotated-secret')
})

test('CRM static bearer, fallback key, safe errors, malformed key and transport failure', async () => {
  let options: RequestInit | undefined
  const gateway = new CrmGatewaySmsAdapter(config, async (_, init) => {
    options = init
    return Response.json({ data: { sendCommandId: 'cmd' } })
  })
  assert.deepEqual(await gateway.send({ ...message, fallback: true }), {
    messageId: 'cmd',
    sendCommandId: 'cmd',
  })
  assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer static-bearer')
  assert.equal(new Headers(options?.headers).get('Idempotency-Key'), 'medusa_comms:' + message.id + ':fb1')
  for (const id of ['x', 'bad key', 'x'.repeat(200)])
    assert.deepEqual(await gateway.send({ ...message, id }), {
      error: 'invalid_idempotency_key',
      retryable: false,
    })
  for (const [status, code, error, retryable] of [
    [400, 'SMS_EMBEDDED_PHONE_DISALLOWED', 'SMS_EMBEDDED_PHONE_DISALLOWED', false],
    [409, 'SEND_TARGET_AMBIGUOUS', 'SEND_TARGET_AMBIGUOUS', true],
    [409, '', 'carrier_opt_out', false],
    [503, 'OUTBOUND_RECIPIENT_OPTED_OUT', 'carrier_opt_out', false],
    [429, '', 'provider_unavailable', true],
    [503, '', 'provider_unavailable', true],
  ] as const) {
    const adapter = new CrmGatewaySmsAdapter(config, async () =>
      Response.json({ error: { code } }, { status }),
    )
    assert.deepEqual(await adapter.send(message), { error, retryable })
  }
  const timeout = new CrmGatewaySmsAdapter(config, async () => {
    throw new Error('network')
  })
  assert.deepEqual(await timeout.send(message), { error: 'provider_unavailable', retryable: true })
})

test('Zernio v2 URL, idempotency, body and response classifications', async () => {
  let options: RequestInit | undefined
  const adapter = new ZernioSmsAdapter(config, async (url, init) => {
    assert.equal(url, 'https://api.zernio.com/v2/messages')
    options = init
    return Response.json({ id: 'zid' })
  })
  assert.deepEqual(await adapter.send(message), { messageId: 'zid' })
  assert.equal(options?.method, 'POST')
  assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer direct-key')
  assert.equal(new Headers(options?.headers).get('Idempotency-Key'), 'medusa_comms:' + message.id)
  assert.deepEqual(JSON.parse(String(options?.body)), {
    accountId: 'direct',
    to: message.to,
    message: message.text,
  })
  for (const status of [400, 403, 409, 429, 500]) {
    const sender = new ZernioSmsAdapter(config, async () =>
      Response.json({ error: 'recipient_opted_out' }, { status }),
    )
    const retryable = status >= 429
    const error = retryable
      ? 'provider_unavailable'
      : status === 409
        ? 'carrier_opt_out'
        : 'provider_http_' + status
    assert.deepEqual(await sender.send(message), { error, retryable })
  }
})

test('CRM authentication covers the exact bytes and both replay boundaries', (t) => {
  const now = 1800000000
  t.mock.method(Date, 'now', () => now * 1000)
  const raw = Buffer.from(' {"keyword":"STOP"} '),
    secret = 'webhook-secret'
  for (const offset of [-301, -300, 0, 300, 301]) {
    const ts = String(now + offset)
    const sig =
      'sha256=' +
      createHmac('sha256', secret)
        .update(ts + '.')
        .update(raw)
        .digest('hex')
    assert.equal(verifyCrmSignature(raw, ts, sig, secret), Math.abs(offset) <= 300)
    assert.equal(verifyCrmSignature(raw, ts, sig), false)
    assert.equal(verifyCrmSignature(raw.subarray(1), ts, sig, secret), false)
    assert.equal(verifyCrmSignature(raw, ts, sig + '0', secret), false)
  }
})
