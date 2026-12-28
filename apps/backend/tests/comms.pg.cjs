// Uses a fresh PG17 cluster accessible only through a private Unix socket.
const { before, after, test } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { generateKeyPairSync, randomBytes, randomUUID, sign } = require('node:crypto')
const { mkdtempSync, rmSync } = require('node:fs')
const { setTimeout: wait } = require('node:timers/promises')
const { runMigrations, run } = require('graphile-worker')
const { Migration20261228141500 } = require('../src/modules/legacy-content/migrations/Migration20261228141500')
const { database } = require('../src/modules/payment-shared/security')
const { commsTasks } = require('../src/worker/registry')
const { workerOptions, runnerPreset } = require('../src/worker/runtime')
const {
  smsRuntime,
  readChannels,
  readTemplate,
  writeTemplate,
  writeChannel,
  suppress,
  unblock,
} = require('../src/lib/comms/store')
const { CommsTemplateWrite, CommsLogs, CommsChannels, SmsSuppressions } = require('../src/shared/contracts/comms')
const { enqueueSms, sendSmsJob, telnyxWebhook } = require('../src/lib/comms/sms/service')
const { customizedMail } = require('../src/lib/email-management')
const { deliverNotification } = require('../src/lib/paid-notifications')
const { deliverInvoiceEmail } = require('../src/lib/invoice-email')
const { accountMailer, resetAccountEmailTransporterForTests } = require('../src/adapters/account-email')
const { customEmailSender } = require('../src/adapters/custom-outbox-email')
const admin = require('../src/lib/comms/admin')
const pg = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' })
let db, dir, started, options
const actor = 'user_fixture'
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const webhook_secret = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64')
const api_key = 'fixture_' + randomBytes(20).toString('hex')
const config = { provider_mode: 'telnyx', from_number: '+12125550111', webhook_enabled: true }
const phone = '+12125550123',
  key = 'sms_order_delivered'
const get = async (id) => (await db.query('SELECT * FROM d4u_comms_delivery_log WHERE id=$1', [id])).rows[0]
async function until(work) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const result = await work()
    if (result) return result
    await wait(40)
  }
  assert.fail('Timed out waiting for delivery')
}
async function http(
  handler,
  method,
  path,
  body = {},
  params = {},
  pages = ['email-manage'],
  expected = 200,
  query = {},
) {
  let status = 200,
    out
  const req = {
    method,
    originalUrl: '/admin/comms/' + path,
    body,
    params,
    query,
    staff_grant: { enabled: true, pages },
    auth_context: { actor_type: 'user', actor_id: actor },
  }
  const res = {
    setHeader() {},
    status(n) {
      status = n
      return this
    },
    json(data) {
      out = JSON.parse(JSON.stringify(data))
    },
  }
  await handler(req, res)
  assert.equal(status, expected, JSON.stringify(out))
  return out
}
async function edit(channel, key, changes) {
  const template = await readTemplate(db, channel, key)
  const fields = Object.fromEntries(Object.keys(CommsTemplateWrite.shape).map((k) => [k, template[k]]))
  return writeTemplate(db, channel, key, { ...fields, ...changes }, actor)
}
before(async () => {
  assert.match(pg('initdb', '--version'), / 17\./)
  dir = mkdtempSync('/tmp/comms-pg17-')
  pg('initdb', '-D', dir + '/db', '-A', 'trust', '-U', 'postgres', '-E', 'UTF8', '--locale=C')
  pg('pg_ctl', '-D', dir + '/db', '-l', dir + '/postgres.log', '-o', "-F -p 5432 -h '' -k " + dir, '-w', 'start')
  started = true
  process.env = {
    PATH: process.env.PATH,
    NODE_ENV: 'test',
    BUSINESS_ENVIRONMENT: 'test',
    DATABASE_URL: 'postgresql://postgres@localhost/postgres?host=' + dir,
    STOREFRONT_URL: 'https://testmedusa.365d4u.com',
    TRACKING_CONFIG_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  }
  db = database(process.env.DATABASE_URL)
  options = await workerOptions()
  await runMigrations(options)
  await db.query(`CREATE TABLE d4u_content_record(id text,key text,payload jsonb,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
 CREATE FUNCTION d4u_invoice_actor_name(text) RETURNS text AS 'SELECT $1' LANGUAGE SQL`)
  for (let pass = 0; pass < 2; pass++) {
    const migration = new Migration20261228141500(null, null)
    await migration.up()
    for (const stmt of migration.getQueries()) await db.query(String(stmt))
  }
})
after(async () => {
  resetAccountEmailTransporterForTests()
  await db?.end()
  await options?.pgPool.end()
  if (started) pg('pg_ctl', '-D', dir + '/db', '-m', 'fast', '-w', 'stop')
  if (dir) rmSync(dir, { recursive: true })
})
test('PG17 migration rerun, IAM, encrypted config, concurrent writers and secret-free audit', async () => {
  const path = 'channels/sms_channel'
  const read = await http(admin.channels, 'GET', 'channels', {}, {}, ['email-log'])
  assert.equal(CommsChannels.parse(read).sms_channel.provider_mode, 'disabled')
  await http(admin.updateChannel, 'PUT', path, {}, { configKey: 'sms_channel' }, ['email-log'], 403)
  await http(admin.sendTest, 'POST', 'test-send', {}, {}, ['email-log'], 403)
  const input = { version: 0, ...config, api_key, webhook_secret }
  const original = process.env.TRACKING_CONFIG_ENCRYPTION_KEY
  delete process.env.TRACKING_CONFIG_ENCRYPTION_KEY
  await http(admin.updateChannel, 'PUT', path, input, { configKey: 'sms_channel' }, undefined, 503)
  process.env.TRACKING_CONFIG_ENCRYPTION_KEY = original
  const response = await http(admin.updateChannel, 'PUT', path, input, { configKey: 'sms_channel' })
  assert.equal(response.api_key_masked, '••••' + api_key.slice(-4))
  assert.equal(response.has_webhook_secret, true)
  assert.equal((await smsRuntime(db)).api_key, api_key)
  const updates = await Promise.allSettled(
    [1, 2].map(() => writeChannel(db, 'sms_channel', { version: 1, ...config }, actor)),
  )
  assert.equal(updates.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(updates.find((r) => r.status === 'rejected').reason.code, 'version_conflict')
  assert.equal((await smsRuntime(db)).api_key, api_key)
  const raw = JSON.stringify([
    response,
    await readChannels(db),
    (await db.query('SELECT * FROM d4u_comms_channel_config')).rows,
    (await db.query('SELECT * FROM d4u_content_record')).rows,
  ])
  for (const secret of [api_key, webhook_secret]) assert.ok(!raw.includes(secret))
})
test('template GET, preview, legacy fallback, optimistic edit and versioned reset', async () => {
  const path = 'templates/email/invoice',
    params = { channel: 'email', key: 'invoice' }
  assert.equal((await http(admin.templates, 'GET', 'templates')).templates.length, 13)
  const value = { templates: [{ id: 'invoice', subject: 'Old #{{ORDER_ID}}', html: '<p>old</p>' }] }
  await db.query("INSERT INTO d4u_content_record(key,payload) VALUES('settings:email-templates',$1)", [value])
  const mail = () => customizedMail('invoice', { ORDER_ID: '42' }, { subject: 'base', html: 'base' })
  assert.equal((await mail()).subject, 'Old #42')
  const updated = await edit('email', 'invoice', {
    body_html: '<p>{{ORDER_ID}}</p>',
    subject: 'New #{{ORDER_ID}}',
    use_brand_layout: true,
  })
  assert.equal(updated.version, 1)
  assert.equal((await mail()).subject, 'New #42')
  const preview = await http(
    admin.previewTemplate,
    'POST',
    path + '/preview',
    { variables: { ORDER_ID: '<img>' } },
    params,
  )
  assert.match(preview.html, /<!doctype html>/i)
  assert.match(preview.html, /&lt;img&gt;/)
  await http(admin.resetTemplate, 'POST', path + '/reset', { version: 0 }, params, undefined, 409)
  await http(admin.resetTemplate, 'POST', path + '/reset', { version: 1 }, params)
  assert.equal((await mail()).subject, 'Old #42')
  await db.query("DELETE FROM d4u_content_record WHERE key='settings:email-templates'")
  assert.equal((await http(admin.template, 'GET', path, {}, params)).is_customized, false)
  assert.equal((await mail()).subject, 'base')
  for (const name of [key, 'sms_customer_support_reply', 'sms_order_shipped'])
    await edit('sms', name, { enabled: true })
  const sms = await http(
    admin.previewTemplate,
    'POST',
    'templates/sms/' + key + '/preview',
    {},
    { channel: 'sms', key },
  )
  assert.equal(sms.analysis.segment_count, 1)
})
test('real Graphile worker dedupes, forces dry-run, rejects non-US, spam, unsafe content and blocked numbers', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => assert.fail('external SMS in test'))
  const runner = await run({
    ...options,
    preset: runnerPreset(),
    taskList: commsTasks(db),
    noHandleSignals: true,
    pollInterval: 40,
  })
  try {
    const input = { template_key: key, recipient: phone, idempotency_key: randomUUID() }
    const finish = async (id) =>
      until(async () => {
        const row = await get(id)
        return row.status !== 'queued' && row
      })
    const [a, b] = await Promise.all([enqueueSms(db, input), enqueueSms(db, input)])
    assert.equal(a.id, b.id)
    const row = await finish(a.id)
    assert.equal(row.status, 'dry_run')
    assert.match(row.provider_message_id, /^dry_run_/)
    for (const [payload, reason] of [
      [{}, 'rate_limited'],
      [{ recipient: '+8613812345678' }, 'non_us_ca_number'],
      [{ template_key: 'sms_custom_update' }, 'template_disabled'],
      [
        { template_key: 'sms_customer_support_reply', variables: { MESSAGE: 'call (212) 555-0199' } },
        'embedded_phone_not_allowed',
      ],
      [
        { template_key: 'sms_customer_support_reply', variables: { MESSAGE: '中'.repeat(700) } },
        'too_many_segments',
      ],
      [
        { template_key: 'sms_order_shipped', variables: { TRACKING_URL: 'https://bad.example/path' } },
        'unapproved_link_host',
      ],
    ]) {
      const result = await http(admin.sendTest, 'POST', 'test-send', {
        channel: 'sms',
        template_key: key,
        recipient: phone,
        ...payload,
      })
      const row = await finish(result.id)
      assert.equal(row.error_code, reason)
      assert.equal(row.is_test, true)
    }
    await suppress(db, phone, 'admin_block', actor)
    const blocked = await enqueueSms(db, { ...input, idempotency_key: randomUUID() })
    assert.equal((await finish(blocked.id)).status, 'suppressed')
    await unblock(db, phone)
    assert.equal(globalThis.fetch.mock.callCount(), 0)
  } finally {
    await runner.stop()
  }
})
function webhook(event_type, payload, invalid = false) {
  const raw = Buffer.from(JSON.stringify({ data: { event_type, payload } }))
  const ts = String(Math.floor(Date.now() / 1000))
  const signature = sign(null, Buffer.concat([Buffer.from(ts + '|'), raw]), privateKey).toString('base64')
  return telnyxWebhook(db, raw, ts, invalid ? 'invalid' : signature)
}
test('signed Telnyx STOP and delivery events are idempotent, carrier opt-outs cannot be downgraded', async (t) => {
  const recipient = '+12125550124'
  process.env.COMMS_TEST_SMS_ALLOWLIST = recipient
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'https://api.telnyx.com/v2/messages')
    assert.equal(opts.headers.Authorization, 'Bearer ' + api_key)
    assert.equal(JSON.parse(opts.body).to, recipient)
    return Response.json({ data: { id: 'telnyx-message' } })
  })
  const send = async () => {
    const { id } = await enqueueSms(db, { template_key: key, recipient, idempotency_key: randomUUID() })
    const job = { id, variables: {}, dry_run: false }
    await sendSmsJob(db, job)
    await sendSmsJob(db, job)
    return get(id)
  }
  const row = await send()
  assert.equal(row.status, 'sent')
  const event = { id: 'telnyx-message', to: [{ status: 'delivered' }] }
  for (const type of ['message.finalized', 'message.finalized', 'message.sent']) await webhook(type, event)
  assert.equal((await get(row.id)).status, 'delivered')
  const inbound = { id: 'stop-message', text: 'STOP', from: { phone_number: recipient } }
  await assert.rejects(webhook('message.received', inbound, true), { status: 401 })
  for (let n = 0; n < 2; n++) await webhook('message.received', inbound)
  await assert.rejects(suppress(db, recipient, 'admin_block', actor), { status: 409 })
  await assert.rejects(unblock(db, recipient), { status: 409 })
  assert.equal((await send()).status, 'suppressed')
  assert.equal(globalThis.fetch.mock.callCount(), 1)
  const listing = await http(admin.listSuppressions, 'GET', 'sms-suppressions')
  assert.equal(SmsSuppressions.parse(listing).suppressions[0].reason, 'stop')
  delete process.env.COMMS_TEST_SMS_ALLOWLIST
})
test('test send and retry are limited to known failures with safe inputs', async () => {
  const path = 'test-send'
  const body = { channel: 'email', recipient: 'customer@example.test', template_key: 'invoice' }
  const dry = await http(admin.sendTest, 'POST', path, body)
  assert.equal(dry.status, 'dry_run')
  const failed = await http(admin.sendTest, 'POST', path, { ...body, dry_run: false })
  assert.equal(failed.error_code, 'smtp_rejected')
  const auth = await http(admin.sendTest, 'POST', path, {
    ...body,
    template_key: 'account_auth_code',
    dry_run: false,
  })
  for (const [id, status] of [
    [dry.id, 409],
    [auth.id, 409],
    [failed.id, 200],
    [failed.id, 409],
  ])
    await http(admin.retryDelivery, 'POST', 'logs/' + id + '/retry', {}, { id }, undefined, status)
  const result = await http(admin.deliveryLogs, 'GET', 'logs', {}, {}, ['email-log'], 200, {
    is_test: 'true',
    channel: 'email',
  })
  assert.equal(CommsLogs.parse(result).count, 4)
  assert.ok(!JSON.stringify(result).includes(body.recipient))
  assert.ok((await http(admin.overview, 'GET', 'overview')).stats_7d.length)
})
test('GET /logs merges legacy d4u_content_record email logs with masking and deduplication', async () => {
  await db.query(
    `INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES
    ('legacy_inv_1','invoice-mail:test:7788:customer:abc','{"invoice_number":"7788","recipient":"legacy-buyer@example.test","state":"sent","message_id":"legacy-msg-7788"}',now()-interval '2 days',now()-interval '2 days'),
    ('legacy_paid_1','paid-notification:test:7789:customer_email','{"order_no":"7789","recipient":"vip-buyer@example.test","channel":"customer_email","state":"delivered","message_id":"legacy-msg-7789"}',now()-interval '1 day',now()-interval '1 day')`,
  )
  const byOrder = await http(admin.deliveryLogs, 'GET', 'logs', {}, {}, ['email-log'], 200, {
    channel: 'email',
    order_no: '7788',
  })
  const parsedOrder = CommsLogs.parse(byOrder)
  assert.equal(parsedOrder.count, 1)
  assert.equal(parsedOrder.logs[0].template_key, 'invoice')
  assert.equal(parsedOrder.logs[0].provider, 'smtp_legacy')
  assert.equal(parsedOrder.logs[0].can_retry, false)
  assert.ok(!JSON.stringify(parsedOrder).includes('legacy-buyer@example.test'))

  const byPaid = await http(admin.deliveryLogs, 'GET', 'logs', {}, {}, ['email-log'], 200, {
    q: '7789',
  })
  const parsedPaid = CommsLogs.parse(byPaid)
  assert.equal(parsedPaid.count, 1)
  assert.equal(parsedPaid.logs[0].template_key, 'customer_processing_order')
  assert.equal(parsedPaid.logs[0].status, 'delivered')
})
test('all nine live email send paths, default routing, per-scene overrides, disabling and isolated log failures', async (t) => {
  const messages = []
  const buyer = 'buyer@example.test',
    internal = 'zsc@365d4u.top'
  Object.assign(process.env, {
    PAID_SMTP_HOST: 'smtp.invalid',
    PAID_SMTP_USER: 'fixture',
    PAID_SMTP_PASSWORD: 'fixture',
    PAID_SMTP_FROM: 'sender@example.test',
    CUSTOM_ORDER_EMAIL_ENABLED: 'true',
  })
  t.mock.method(require('nodemailer'), 'createTransport', () => ({
    use() {},
    close() {},
    async sendMail(mail) {
      messages.push(mail)
      return { accepted: [mail.to.address || mail.to], messageId: mail.messageId }
    },
  }))
  const mail = { subject: 'Sample', html: '<b>Sample</b>', text: 'Sample' }
  const invoice = (channel) =>
    deliverInvoiceEmail({
      channel,
      mail,
      environment: 'test',
      message_id: randomUUID(),
      invoice_number: '123',
      recipient: channel === 'customer' ? buyer : internal,
    })
  const paid = (channel) =>
    deliverNotification({
      channel,
      email_body: mail,
      environment: 'test',
      recipient: buyer,
      email: internal,
      queue: 'order_paid_test',
      message_id: randomUUID(),
      order_no: '123',
    })
  await invoice('customer')
  await invoice('admin_copy')
  for (const channel of [
    'email',
    'customer_email',
    'customer_installment_failed',
    'klarna_failed_email',
    'on_hold_email',
  ])
    await paid(channel)
  assert.deepEqual(
    messages.map((m) => m.to),
    [buyer, internal, internal, buyer, buyer, internal, internal],
  )
  const otp = accountMailer()
  await otp(buyer, 'login', '873251', new AbortController().signal, Date.now() + 6000)
  assert.match(messages.at(-1).html, /873251/)
  const receipt = customEmailSender()
  const custom = () =>
    receipt('demo', {
      currency_code: 'usd',
      recipient: buyer,
      items: [
        {
          item_type: 'flow_order_milestone',
          order_no: 'C1000',
          order_id: 'demo',
          amount_cents: 2000,
          label: 'Design',
        },
      ],
    })
  await custom()
  assert.equal(messages.length, 9)
  const saved = await until(async () => {
    const rows = (await db.query("SELECT * FROM d4u_comms_delivery_log WHERE channel='email' AND is_test=false"))
      .rows
    return rows.length === 9 && rows
  })
  assert.equal(new Set(saved.map((r) => r.template_key)).size, 9)
  assert.ok(!JSON.stringify(saved).includes('873251'))
  const recipients = {
    version: 0,
    payment_internal: { test: 'a@example.test, b@example.test' },
    invoice_copy: { test: ['copy@example.test'] },
    klarna_alert: { test: 'klarna@example.test' },
    payment_hold: { test: 'hold@example.test' },
  }
  await writeChannel(db, 'internal_recipients', recipients, actor)
  await invoice('admin_copy')
  await paid('email')
  await paid('klarna_failed_email')
  await paid('on_hold_email')
  assert.deepEqual(
    messages.slice(-5).map((m) => m.to),
    ['copy@example.test', 'a@example.test', 'b@example.test', 'klarna@example.test', 'hold@example.test'],
  )
  await edit('email', 'account_auth_code', { subject: 'Login {{CODE}}', body_html: '<b>{{CODE}}</b>' })
  await otp(buyer, 'login', '873251', new AbortController().signal, Date.now() + 6000)
  assert.equal(messages.at(-1).subject, 'Login 873251')
  await edit('email', 'custom_order_milestone', { enabled: false })
  await edit('email', 'invoice_hold_internal', { enabled: false })
  const n = messages.length
  assert.equal(await custom(), 'SUPPRESS_TEMPLATE_DISABLED')
  assert.deepEqual(await paid('on_hold_email'), { suppressed: true })
  assert.equal(messages.length, n)
  await db.query('ALTER TABLE d4u_comms_delivery_log RENAME TO unavailable_log')
  try {
    await invoice('customer')
    assert.equal(messages.length, n + 1)
    await wait(25)
  } finally {
    await db.query('ALTER TABLE unavailable_log RENAME TO d4u_comms_delivery_log')
  }
})
test('5xx retries use one log, 4xx is terminal, 40300 suppresses and disabled never submits', async (t) => {
  let status = 503
  const request = t.mock.method(globalThis, 'fetch', async () => {
    if (status === 200) return Response.json({ data: { id: 'successful-retry' } })
    return Response.json({ errors: [{ code: status === 403 ? '40300' : 'fixture' }] }, { status })
  })
  async function make(recipient) {
    process.env.COMMS_TEST_SMS_ALLOWLIST = recipient
    const { id } = await enqueueSms(db, { template_key: key, recipient, idempotency_key: randomUUID() })
    return { id, dry_run: false, variables: {} }
  }
  const transient = await make('+12125550125')
  await assert.rejects(sendSmsJob(db, transient), /temporarily unavailable/)
  assert.equal((await get(transient.id)).status, 'queued')
  status = 200
  await sendSmsJob(db, transient)
  assert.equal((await get(transient.id)).provider_message_id, 'successful-retry')
  status = 503
  const exhausted = await make('+12125550129')
  await sendSmsJob(db, exhausted, true)
  const replay = await Promise.allSettled(
    [1, 2].map(() => require('../src/lib/comms/delivery').retry(db, exhausted.id)),
  )
  assert.equal(replay.filter((r) => r.status === 'fulfilled').length, 1)
  const next = replay.find((r) => r.status === 'fulfilled').value
  assert.equal((await get(exhausted.id)).meta_json.retry_id, next.id)
  assert.equal((await get(next.id)).status, 'queued')
  status = 400
  const permanent = await make('+12125550126')
  await sendSmsJob(db, permanent)
  await sendSmsJob(db, permanent)
  assert.equal((await get(permanent.id)).error_code, 'provider_http_400')
  status = 403
  const stop = await make('+12125550127')
  await sendSmsJob(db, stop)
  assert.equal((await get(stop.id)).status, 'suppressed')
  await assert.rejects(unblock(db, '+12125550127'), { status: 409 })
  const { sms_channel } = await readChannels(db)
  await writeChannel(db, 'sms_channel', { version: sms_channel.version, provider_mode: 'disabled' }, actor)
  const disabled = await make('+12125550128')
  await sendSmsJob(db, disabled)
  assert.equal((await get(disabled.id)).error_code, 'channel_disabled')
  assert.equal(request.mock.callCount(), 5)
  delete process.env.COMMS_TEST_SMS_ALLOWLIST
})
