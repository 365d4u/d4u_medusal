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
  assert.equal((await http(admin.templates, 'GET', 'templates')).templates.length, 14)
  const stage='order_progress_notice'
  const paramsStage={channel:'email',key:stage}
  const stagePreview=await http(admin.previewTemplate,'POST','templates/email/'+stage+'/preview',{},paramsStage)
  const {stageEmail}=require('../src/lib/comms/stage-email')
  const {renderTemplate}=require('../src/lib/comms/registry')
  const template=await readTemplate(db,'email',stage)
  const short='https://s.365d4u.com/p/Ab12Cd34'
  for(const mode of ['track','live_chat_notice']) {
    const original=stageEmail([{order_no:'CD1',stage_bucket:'cad',version_no:1,message_text:'',media_snapshot_json:[]}],short,mode)
    const rendered=renderTemplate(template,{ORDER_ID:'CD1',SITE_URL:'https://www.365d4u.com'},original)
    assert.ok(rendered.html.includes('href="'+short+'"'))
    assert.match(rendered.text,mode==='track'?/View Order Progress/:/Open Live Chat & Reply/)
  }
  assert.match(stagePreview.html,/>Sketch<\/span>/)
  assert.match(stagePreview.html,/>Finished Piece<\/span>/)
  assert.match(stagePreview.text,/^#200001 · Sketch$/m)
  assert.match(stagePreview.text,/^#200002 · Finished Piece$/m)
  assert.doesNotMatch(stagePreview.html,/\bV\d+\b/)
  assert.doesNotMatch(stagePreview.text,/\bV\d+\b/)
  assert.equal((await edit('email',stage,{enabled:false})).enabled,false)
  await http(admin.resetTemplate,'POST','templates/email/'+stage+'/reset',{version:1},paramsStage)
  assert.equal((await http(admin.template,'GET','templates/email/'+stage,{},paramsStage)).enabled,true)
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
  assert.equal(failed.error_code, 'smtp_not_configured')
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
  await db.query(`UPDATE d4u_comms_delivery_log SET error_message=$2,error_code=$2,recipient_masked=$2 WHERE id=$1`,
    [failed.id, body.recipient])
  const sanitized = await http(admin.deliveryLogs, 'GET', 'logs', {}, {}, ['email-log'], 200, { q: failed.id })
  assert.equal(sanitized.logs[0].error_code, 'smtp_failed')
  assert.equal(sanitized.logs[0].error_message, null)
  assert.ok(!JSON.stringify(sanitized).includes(body.recipient))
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
  await db.query(`UPDATE d4u_content_record SET payload=payload||$1::jsonb WHERE id='legacy_paid_1'`,
    [{state:'failed',smtp_error:{code:'ESOCKET',command:'CONN',response:'private@example.test'}}])
  const failure = await http(admin.deliveryLogs, 'GET', 'logs', {}, {}, ['email-log'], 200, { q: '7789' })
  assert.equal(CommsLogs.parse(failure).logs[0].error_code, 'smtp_connect_jitter')
  assert.doesNotMatch(JSON.stringify(failure), /private|ESOCKET|CONN/)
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

const crmSecrets = {
  crm_client_secret: 'client-' + randomUUID(),
  crm_bearer_token: 'token-' + randomUUID(),
  crm_webhook_secret: 'hook-' + randomUUID(),
  zernio_api_key: 'zernio-' + randomUUID(),
}
const gateway = {
  provider_mode: 'crm_gateway',
  crm_api_base_url: 'https://crm.example',
  crm_client_id: 'website',
  crm_token_url: 'https://crm.example/oauth/token',
  zernio_account_id: 'direct-account',
  routing_policy: {
    default_provider: 'telnyx',
    default_channel_account_id: 'default-account',
    fallback_provider: 'zernio',
    fallback_channel_account_id: 'backup-account',
    template_overrides: {
      sms_customer_support_reply: { provider: 'zernio', channel_account_id: 'support-account' },
    },
  },
}
async function saveSms(settings) {
  const { version } = (await readChannels(db)).sms_channel
  return http(
    admin.updateChannel,
    'PUT',
    'channels/sms_channel',
    { version, ...settings },
    { configKey: 'sms_channel' },
  )
}
async function queued(recipient, params = {}) {
  process.env.COMMS_TEST_SMS_ALLOWLIST = recipient
  const { id } = await http(admin.sendTest, 'POST', 'test-send', {
    channel: 'sms',
    template_key: key,
    recipient,
    dry_run: false,
    ...params,
  })
  return (
    await db.query('SELECT payload FROM graphile_worker._private_jobs WHERE key=$1', ['comms.send_sms:' + id])
  ).rows[0].payload
}
const block = async (phone) =>
  (await db.query('SELECT * FROM d4u_comms_sms_suppression WHERE phone_e164=$1', [phone])).rows[0]
async function callback(event, expected = 200, options = {}) {
  const { POST } = require('../src/api/webhooks/comms/crm-status/route')
  const rawBody = Buffer.from(JSON.stringify(event, null, 2))
  const ts = String(Math.floor(Date.now() / 1000) + (options.offset ?? 0))
  const signature =
    'sha256=' +
    require('node:crypto')
      .createHmac('sha256', crmSecrets.crm_webhook_secret)
      .update(ts + '.')
      .update(rawBody)
      .digest('hex')
  const headers = { 'X-D4U-Timestamp': ts, 'X-D4U-Signature': signature, ...options.headers }
  let status = 200,
    out
  await POST(
    {
      rawBody: options.tamper ? Buffer.concat([rawBody, Buffer.from(' ')]) : rawBody,
      get: (k) => headers[k],
    },
    {
      status(n) {
        status = n
        return this
      },
      json(data) {
        out = data
      },
    },
  )
  assert.equal(status, expected, JSON.stringify(out))
  if (expected === 200) assert.deepEqual(out, { ok: true })
}
test('CRM admin config is encrypted, masked, preserved on blank and Phase 1 PUT. Missing signature key fails closed', async () => {
  await callback({}, 401)
  const saved = await saveSms({ ...gateway, ...crmSecrets })
  assert.deepEqual(saved.routing_policy, gateway.routing_policy)
  await saveSms({ ...gateway, ...Object.fromEntries(Object.keys(crmSecrets).map((k) => [k, ' '])) })
  const legacy = await saveSms({ provider_mode: 'crm_gateway' })
  assert.deepEqual(legacy.routing_policy, gateway.routing_policy)
  const runtime = await smsRuntime(db)
  const raw = JSON.stringify([
    saved,
    legacy,
    await readChannels(db),
    (await db.query('SELECT * FROM d4u_comms_channel_config')).rows,
    (await db.query('SELECT * FROM d4u_content_record')).rows,
  ])
  for (const [name, value] of Object.entries(crmSecrets)) {
    assert.equal(legacy['has_' + name], true)
    assert.equal(legacy[name + '_masked'], '••••' + value.slice(-4))
    assert.equal(runtime[name], value)
    assert.ok(!raw.includes(value))
  }
})

test('PG17 Graphile payload routes via CRM, isolates probes, pins fallback and never fails over consent or compliance errors', async (t) => {
  await saveSms({ ...gateway, ...crmSecrets })
  await edit('sms', key, { enabled: true })
  await edit('sms', 'sms_customer_support_reply', { enabled: true })
  const calls = []
  let tokens = 0
  const responses = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === gateway.crm_token_url) {
      tokens++
      return Response.json({ access_token: 'oauth-fixture', expires_in: 3600 })
    }
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    return responses.shift()
  })
  const runJob = async (number, params, ...replies) => {
    const job = await queued('+12125550' + number, params)
    responses.push(...replies)
    await sendSmsJob(db, job)
    return get(job.id)
  }
  const ok = () => Response.json({ sendCommandId: randomUUID(), messageId: randomUUID() }, { status: 202 })
  const bad = (status, code) => Response.json({ code }, { status })
  const first = await runJob(201, {}, bad(409, 'SEND_TARGET_AMBIGUOUS'), ok())
  assert.equal(first.status, 'sent')
  assert.equal(first.provider, 'crm_gateway')
  assert.equal(first.meta_json.via, 'crm_gateway')
  assert.equal(first.meta_json.provider, 'zernio')
  assert.equal(first.meta_json.channelAccountId, 'backup-account')
  assert.equal(first.meta_json.fallbackReason, 'SEND_TARGET_AMBIGUOUS')
  assert.ok(first.provider_message_id && first.meta_json.sendCommandId)
  assert.deepEqual(
    calls.map((c) => c.body.provider),
    ['telnyx', 'zernio'],
  )
  assert.deepEqual(
    calls.map((c) => c.headers['Idempotency-Key']),
    ['medusa_comms:' + first.id, 'medusa_comms:' + first.id + ':fb1'],
  )
  assert.equal(calls[0].headers.Authorization, 'Bearer oauth-fixture')
  assert.equal(calls[0].body.channelAccountId, 'default-account')
  const support = await runJob(202, { template_key: 'sms_customer_support_reply' }, ok())
  assert.equal(support.meta_json.channelAccountId, 'support-account')
  const probe = await runJob(203, { provider_override: 'zernio' }, ok())
  assert.equal(probe.meta_json.provider, 'zernio')
  const stopped = await runJob(204, {}, bad(409, 'OUTBOUND_RECIPIENT_OPTED_OUT'))
  assert.equal(stopped.status, 'suppressed')
  assert.equal((await block(stopped.recipient)).source, 'crm_gateway')
  assert.equal((await block(stopped.recipient)).reason, 'carrier_opt_out')
  const refused = await runJob(205, {}, bad(400, 'SMS_EMBEDDED_PHONE_DISALLOWED'))
  assert.equal(refused.status, 'failed')
  assert.equal(calls.length, 6)
  assert.equal(tokens, 1)
  const job = await queued('+12125550206')
  responses.push(bad(503), bad(429), ok())
  await assert.rejects(sendSmsJob(db, job), /temporarily unavailable/)
  assert.equal((await get(job.id)).status, 'queued')
  await sendSmsJob(db, job)
  assert.equal((await get(job.id)).status, 'sent')
  assert.deepEqual(
    calls.slice(6).map((c) => c.body.provider),
    ['telnyx', 'zernio', 'zernio'],
  )
  assert.equal(calls.at(-1).headers['Idempotency-Key'], 'medusa_comms:' + job.id + ':fb1')
  await saveSms({ ...gateway, routing_policy: {}, crm_token_url: null })
  const single = await queued('+12125550207')
  responses.push(bad(503))
  await assert.rejects(sendSmsJob(db, single), /temporarily unavailable/)
  assert.equal(calls.length, 10)
  assert.equal(calls.at(-1).headers.Authorization, 'Bearer ' + crmSecrets.crm_bearer_token)
  delete process.env.COMMS_TEST_SMS_ALLOWLIST
  await sendSmsJob(db, single)
  assert.equal((await get(single.id)).status, 'dry_run')
  assert.equal(calls.length, 10)
})

test('GET /admin/comms/logs exposes only the safe Telnyx to Zernio fallback badge', async (t) => {
  const { GET } = require('../src/api/admin/comms/logs/route')
  await saveSms({ ...gateway, ...crmSecrets, crm_token_url: null })
  await edit('sms', key, { enabled: true })
  const providers = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    providers.push(JSON.parse(init.body).provider)
    return providers.length === 1
      ? Response.json({}, { status: 503 })
      : Response.json({ messageId: 'badge-msg', sendCommandId: 'private-command' }, { status: 202 })
  })
  const recipient = '+12125550213'
  t.after(() => { delete process.env.COMMS_TEST_SMS_ALLOWLIST })
  const job = await queued(recipient)
  await sendSmsJob(db, job)
  assert.deepEqual(providers, ['telnyx', 'zernio'])
  const patch = (meta) => db.query(
    'UPDATE d4u_comms_delivery_log SET meta_json=meta_json||$2::jsonb WHERE id=$1',
    [job.id, meta],
  )
  await patch({ toPhone: recipient, body: 'private-body', token: crmSecrets.crm_bearer_token })
  const read = async (filter = {}) => {
    const result = await http(GET, 'GET', 'logs', {}, {}, ['email-log'], 200, { q: job.id, ...filter })
    const { logs, count } = CommsLogs.parse(result)
    assert.equal(count, 1)
    assert.equal(logs[0].recipient_masked, '••••0213')
    for (const value of [recipient, 'private-body', 'private-command', 'backup-account', crmSecrets.crm_bearer_token])
      assert.ok(!JSON.stringify(result).includes(value))
    return logs[0]
  }
  const route = {
    via: 'crm_gateway', provider: 'zernio', primaryProvider: 'telnyx', fallbackReason: 'provider_unavailable',
  }
  assert.deepEqual((await read()).meta_json, route)
  assert.deepEqual((await read({ channel: 'sms' })).meta_json, route)
  await patch({ fallbackReason: 'private-body ' + recipient })
  assert.equal((await read()).meta_json, undefined)
})

test('direct Zernio submits v2 and persists 409 suppression', async (t) => {
  await saveSms({ ...gateway, ...crmSecrets, provider_mode: 'zernio' })
  await edit('sms', key, { enabled: true })
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([url, JSON.parse(init.body)])
    return calls.length === 1
      ? Response.json({ messageId: 'z-msg' })
      : Response.json({ code: 'recipient_opted_out' }, { status: 409 })
  })
  const success = await queued('+12125550208')
  await sendSmsJob(db, success)
  assert.equal((await get(success.id)).provider_message_id, 'z-msg')
  assert.equal(calls[0][0], 'https://api.zernio.com/v2/messages')
  assert.equal(calls[0][1].accountId, 'direct-account')
  const stop = await queued('+12125550209')
  await sendSmsJob(db, stop)
  assert.equal((await get(stop.id)).status, 'suppressed')
  assert.equal((await block('+12125550209')).source, 'zernio')
  delete process.env.COMMS_TEST_SMS_ALLOWLIST
})

test('CRM POST verifies signatures, correlates fallback and provider IDs, orders consent durably and protects admin blocks', async () => {
  await saveSms({ ...gateway, ...crmSecrets })
  const toPhone = '+12125550210'
  const id = randomUUID()
  await db.query(
    `INSERT INTO d4u_comms_delivery_log(id,channel,template_key,recipient,recipient_masked,provider,status,meta_json)
    VALUES ($1,'sms',$2,$3,'***','crm_gateway','sent',$4)`,
    [id, key, toPhone, { idempotencyKey: 'medusa_comms:' + id + ':fb1' }],
  )
  const event = {
    eventType: 'sms.status',
    eventId: randomUUID(),
    provider: 'zernio',
    channelAccountId: 'account',
    occurredAt: '2026-12-01T00:00:01Z',
    toPhone,
    sendCommandId: 'cmd',
    messageId: 'msg',
    status: 'delivered',
    idempotencyKey: 'medusa_comms:' + id + ':fb1',
  }
  for (const options of [
    { offset: -301 },
    { offset: 301 },
    { tamper: true },
    { headers: { 'X-D4U-Signature': 'sha256=aa' } },
    { headers: { 'X-D4U-Timestamp': 'invalid' } },
  ])
    await callback(event, 401, options)
  await callback({ eventType: 'invalid' }, 400)
  await callback({ ...event, idempotencyKey: 'medusa_comms:' + id, eventId: randomUUID(), status: 'failed' })
  assert.equal((await get(id)).status, 'sent')
  await Promise.all([callback(event), callback(event)])
  const delivered = await get(id)
  assert.equal(delivered.status, 'delivered')
  assert.deepEqual(delivered.meta_json.eventIds, [event.eventId])
  assert.equal(delivered.provider_message_id, event.messageId)
  await callback({ ...event, eventId: randomUUID(), status: 'sent', occurredAt: '2026-12-01T00:00:00Z' })
  assert.deepEqual(await get(id), delivered)
  const failedId = randomUUID()
  await db.query(
    `INSERT INTO d4u_comms_delivery_log(id,channel,template_key,recipient,recipient_masked,provider,status,provider_message_id)
    VALUES ($1,'sms',$2,$3,'***','crm_gateway','sent','cmd2')`,
    [failedId, key, toPhone],
  )
  const failure = {
    ...event,
    eventId: randomUUID(),
    idempotencyKey: 'other-system-key',
    sendCommandId: 'cmd2',
    messageId: 'msg2',
    status: 'failed',
    failureCode: 'OUTBOUND_RECIPIENT_OPTED_OUT',
    failureMessage: 'Recipient opted out',
  }
  await callback(failure)
  const failed = await get(failedId)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error_code, failure.failureCode)
  assert.equal(failed.error_message, failure.failureMessage)
  assert.equal((await block(toPhone)).reason, 'carrier_opt_out')
  const stop = {
    eventType: 'sms.opt_out',
    eventId: randomUUID(),
    provider: 'telnyx',
    phone: '(212) 555-0210',
    keyword: 'STOP',
    occurredAt: '2026-12-01T00:00:02Z',
  }
  const start = {
    ...stop,
    eventId: randomUUID(),
    eventType: 'sms.opt_in',
    keyword: 'START',
    occurredAt: '2026-12-01T00:00:03Z',
  }
  await callback(stop)
  const saved = await block(toPhone)
  assert.equal(saved.reason, 'stop')
  assert.equal(saved.source, 'crm_webhook')
  assert.equal(saved.note, 'STOP')
  await callback(stop)
  assert.deepEqual(await block(toPhone), saved)
  await callback(start)
  await callback(stop)
  await callback(failure)
  assert.equal(await block(toPhone), undefined)
  await callback({ ...stop, eventId: randomUUID(), occurredAt: '2026-12-01T00:00:04Z' })
  await callback({ ...start, eventId: randomUUID() })
  assert.equal((await block(toPhone)).reason, 'stop')
  const adminPhone = '+12125550211'
  await suppress(db, adminPhone, 'admin_block', actor)
  await callback({ ...stop, eventId: randomUUID(), phone: adminPhone })
  await callback({ ...start, eventId: randomUUID(), phone: adminPhone })
  assert.equal((await block(adminPhone)).reason, 'admin_block')
})

test('an early CRM callback wins the worker race and optedOut alone blocks until a later START', async (t) => {
  await saveSms({ ...gateway, ...crmSecrets, crm_token_url: null })
  await edit('sms', key, { enabled: true })
  const recipient = '+12125550212'
  const job = await queued(recipient)
  const event = {
    eventType: 'sms.status',
    eventId: randomUUID(),
    provider: 'telnyx',
    occurredAt: '2026-12-01T00:00:00Z',
    toPhone: recipient,
    sendCommandId: 'early-cmd',
    messageId: 'early-msg',
    status: 'failed',
    optedOut: true,
    idempotencyKey: 'medusa_comms:' + job.id,
  }
  const request = t.mock.method(globalThis, 'fetch', async () => {
    await callback(event)
    return Response.json({}, { status: 503 })
  })
  await sendSmsJob(db, job)
  assert.equal(request.mock.callCount(), 1)
  const row = await get(job.id)
  assert.equal(row.status, 'failed')
  assert.equal(row.meta_json.submitting, undefined)
  assert.equal(row.provider_message_id, 'early-msg')
  assert.equal((await block(recipient)).reason, 'carrier_opt_out')
  await callback({
    eventType: 'sms.opt_in',
    eventId: randomUUID(),
    provider: 'telnyx',
    phone: recipient,
    keyword: 'START',
    occurredAt: '2026-12-01T00:00:01Z',
  })
  assert.equal(await block(recipient), undefined)
  delete process.env.COMMS_TEST_SMS_ALLOWLIST
})
