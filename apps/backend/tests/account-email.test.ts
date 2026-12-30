import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createServer } from 'node:net'
import { once } from 'node:events'
import nodemailer, { type SendMailOptions, type SMTPPoolOptions } from 'nodemailer'
import { accountMailer, resetAccountEmailTransporterForTests } from '../src/adapters/account-email'
import { customEmailSender } from '../src/adapters/custom-outbox-email'
import { sendOutboxMail } from '../src/lib/mail-outbox'
import { accountSmtpSettings, paidSmtpSettings } from '../src/lib/paid-smtp'
import { loginOtpDeliveryTimeoutMs } from '../src/modules/customer-account/otp'
import { renderAccountEmail } from '../src/lib/account-email-template'
import { mailEscape } from '../src/lib/mail-escape'
import type { AccountOtpPurpose } from '../src/shared/contracts'

const scenarios = [
  {
    purpose: 'login',
    subject: '008705 is your 365D4U sign-in code',
    preview: 'Enter 008705 to sign in to your 365D4U account. Valid for 10 minutes.',
    heading: 'Your verification code',
    intro: 'Use this one-time code to verify your email and access your 365D4U account.',
    note: 'Never share this code with anyone. Our team will never ask you for your sign-in code. If you didn’t request this email, you can safely ignore it.',
  },
  {
    purpose: 'password_reset',
    subject: '008705 is your 365D4U password reset code',
    preview: 'Enter 008705 to reset your 365D4U password. Valid for 10 minutes.',
    heading: 'Reset your password',
    intro: 'Use this one-time code to choose a new password for your 365D4U account.',
    note: 'Didn’t request a password reset? You can safely ignore this email—your current password will remain unchanged.',
  },
  {
    purpose: 'set_password',
    subject: '008705 is your 365D4U password setup code',
    preview: 'Enter 008705 to set a password for your 365D4U account. Valid for 10 minutes.',
    heading: 'Set your account password',
    intro: 'Use this one-time code to add a password to your 365D4U account.',
    note: 'Didn’t request this code? You can safely ignore this email—no password will be added without entering it.',
  },
] as const

const brand = '365D4U | Custom365D · Masterpiece Innovation Design Co., Limited.'
const help = 'Need help? support@365d4u.com'
const expiry = 'Expires in 10 minutes · Single-use code'
const defaultLogoUrl = 'https://img.3654u.top/c365/brand/logo-365d4u-light.png'

function setEnv(t: TestContext, key: string, value?: string) {
  const previous = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
}

for (const scenario of scenarios) {
  test(`${scenario.purpose} uses the same OTP, purpose and safety copy in both email parts`, t => {
    setEnv(t, 'EMAIL_BRAND_LOGO_LIGHT_URL')
    const { subject, text, html } = renderAccountEmail(scenario.purpose, '008705')
    assert.equal(subject, scenario.subject)
    assert.equal(text, [
      '365D4U', '', scenario.heading, scenario.intro, '', '008705', expiry, '', scenario.note, '', brand, help,
    ].join('\n'))
    const preview = html.match(/<body[^>]*>\s*<div[^>]*display:none[^>]*>([^<]+)<\/div>/)?.[1]
    assert.equal(preview?.replace(/[\u200C\u00A0]+$/, ''), scenario.preview)
    assert.ok(preview?.includes('\u200C'))
    assert.ok(html.includes(`<img src="${defaultLogoUrl}" alt="365D4U" width="36" height="33"`))
    assert.doesNotMatch(html, />\s*(?:365|D4U)\s*<\/td>/i)
    assert.ok(html.includes(`>${scenario.heading}</h1>`))
    assert.ok(html.includes(scenario.intro))
    assert.ok(html.includes(scenario.note))
    assert.equal(html.match(/>008705</g)?.length, 1)
    assert.ok(html.includes(expiry))
    const withoutTags = html.replace(/<[^>]*>/g, '')
    assert.ok(withoutTags.includes(brand))
    assert.ok(withoutTags.includes(help))
    assert.match(html, /href="mailto:support@365d4u\.com"/)
  })
}

test('obsidian email aligns the white logo with the badge and keeps a single copyable code in light and dark layouts', () => {
  const { html } = renderAccountEmail('login', '385239')
  assert.match(html, /<meta name="color-scheme" content="light dark">/)
  assert.match(html, /<meta name="supported-color-schemes" content="light dark">/)
  assert.match(html, /@media \(prefers-color-scheme: dark\)/)
  assert.match(html, /\[data-ogsc\] \.otp-card/)
  for (const color of ['#121214', '#1B1B1E', '#2E2E33', '#FFFFFF', '#B4B4BC', '#242428', '#E4E4E7']) {
    assert.ok(html.includes(color))
  }
  assert.match(html, /<table[^>]+max-width:520px/)
  assert.match(html, /<td[^>]+bgcolor="#0B0B0D"[^>]*>[\s\S]*?<td align="left" valign="middle">\s*<img\b[^>]*>\s*<\/td>\s*<td align="right" valign="middle">[\s\S]*?>PRIVATE CLIENT<\/span>/)
  const logos = html.match(/<img\b[^>]*>/gi) ?? []
  assert.equal(logos.length, 1)
  assert.ok(logos[0].includes('style="display:block;border:0;outline:none;text-decoration:none;width:36px;height:33px;color:#ffffff;font-size:16px;font-weight:700;letter-spacing:0.06em;line-height:33px;"'))
  assert.match(html, /<div[^>]+font-size:34px[^>]+font-variant-numeric:tabular-nums[^>]+letter-spacing:0\.24em[^>]*>385239<\/div>/)
  assert.doesNotMatch(html.replace(logos[0], ''), /<(?:svg|script|link)\b|\bsrc=|cid:|url\(|https?:\/\//i)
})

test('logo override accepts credential-free HTTPS and escapes query parameters in the image source', t => {
  setEnv(t, 'EMAIL_BRAND_LOGO_LIGHT_URL', 'https://cdn.example.test/logo.png?v=2&variant=light')
  const { html } = renderAccountEmail('login', '385239')
  assert.ok(html.includes('<img src="https://cdn.example.test/logo.png?v=2&amp;variant=light"'))
})

test('empty, malformed, credentialed or unsafe logo overrides fall back to the official image', t => {
  setEnv(t, 'EMAIL_BRAND_LOGO_LIGHT_URL')
  const expected = renderAccountEmail('login', '385239').html
  for (const value of [
    '', '   ', 'javascript:alert(1)', 'http://cdn.example.test/logo.png', 'https:cdn.example.test/logo.png',
    'https:///cdn.example.test/logo.png', 'https://cdn.example.test:bad/logo.png',
    'https://user@cdn.example.test/logo.png', 'https://user:pass@cdn.example.test/logo.png',
    'https://cdn.example.test/logo.png"onerror="alert(1)', "https://cdn.example.test/logo'.png",
    'https://cdn.example.test/\nlogo.png', 'https://cdn.example.test\\logo.png',
  ]) {
    process.env.EMAIL_BRAND_LOGO_LIGHT_URL = value
    assert.equal(renderAccountEmail('login', '385239').html, expected, value)
  }
})

test('mail HTML escapes special characters and rejects malformed codes and unknown purposes before interpolation', () => {
  assert.equal(mailEscape(`<b title="A&B">'code'</b>`), '&lt;b title=&quot;A&amp;B&quot;&gt;&#39;code&#39;&lt;/b&gt;')
  const invalid = { message: 'Invalid account email' }
  for (const code of ['', '12345', '1234567', '１２３４５６', '12345a', ' 123456', '123456\n', '123456\r\nBcc: x@a.test', '<img>', 123456, null]) {
    assert.throws(() => renderAccountEmail('login', code as string), invalid)
  }
  for (const purpose of ['__proto__', 'constructor', '<script>', 'login\r\nBcc: x@a.test']) {
    assert.throws(() => renderAccountEmail(purpose as AccountOtpPurpose, '123456'), invalid)
  }
})

const recipient = 'customer@example.test'
const unavailable = { status: 503, code: 'EMAIL_DELIVERY_UNAVAILABLE', message: 'EMAIL_DELIVERY_UNAVAILABLE' }

function configureSmtp(t: TestContext) {
  resetAccountEmailTransporterForTests()
  t.after(resetAccountEmailTransporterForTests)
  const env = {
    PAID_SMTP_HOST: 'smtp.invalid', PAID_SMTP_USER: 'test', PAID_SMTP_PASSWORD: 'test', PAID_SMTP_FROM: 'sender@example.test',
  }
  for (const [key, value] of Object.entries(env)) setEnv(t, key, value)
  setEnv(t, 'PAID_SMTP_PORT', '465')
  setEnv(t, 'PAID_SMTP_SECURE', 'true')
  for (const key of ['ACCOUNT_SMTP_HOST', 'ACCOUNT_SMTP_PORT', 'ACCOUNT_SMTP_SECURE',
    'ACCOUNT_SMTP_USER', 'ACCOUNT_SMTP_PASSWORD', 'ACCOUNT_SMTP_FROM']) setEnv(t, key)
}

test('accountMailer composes UTF-8 multipart/alternative without attachments for all purposes', async t => {
  configureSmtp(t)
  // Compile the captured messages entirely in memory, with no SMTP connection.
  const stream = nodemailer.createTransport({ streamTransport: true, buffer: true })
  t.after(() => stream.close())
  const messages: SendMailOptions[] = []
  const close = t.mock.fn()
  const create = t.mock.method(nodemailer, 'createTransport', () => ({
    use() {},
    async sendMail(message: SendMailOptions) {
      messages.push(message)
      return { accepted: [recipient] }
    },
    close,
  }))
  const send = accountMailer()
  const { signal } = new AbortController()
  for (const { purpose } of scenarios) {
    await send(recipient, purpose, '008705', signal, Date.now() + 6000)
    const message = messages.shift()!
    assert.deepEqual(message, {
      ...renderAccountEmail(purpose, '008705'), signal: message.signal,
      from: { name: '365D4U', address: 'sender@example.test' }, to: { name: '', address: recipient },
    })
    const raw = (await stream.sendMail(message)).message.toString()
    assert.deepEqual(raw.match(/^Content-Type: [^;\r\n]+/gim), [
      'Content-Type: multipart/alternative', 'Content-Type: text/plain', 'Content-Type: text/html',
    ])
    assert.match(raw, /^Content-Type: text\/plain; charset=utf-8[\s\S]*^Content-Type: text\/html; charset=utf-8/im)
    assert.doesNotMatch(raw, /^Content-(?:Disposition|ID):|cid:/im)
  }
  assert.equal(create.mock.callCount(), 1)
  assert.equal(close.mock.callCount(), 0)
  resetAccountEmailTransporterForTests()
  assert.equal(close.mock.callCount(), 1)
})

test('accountMailer fails closed without SMTP configuration, valid input or a live deadline', async t => {
  configureSmtp(t)
  const create = t.mock.method(nodemailer, 'createTransport', () => { throw new Error('unexpected transport') })
  const send = accountMailer()
  delete process.env.PAID_SMTP_HOST
  assert.throws(accountMailer, unavailable)
  const { signal } = new AbortController()
  await assert.rejects(send(recipient, 'login', '123456\r\n', signal, Date.now() + 6000), unavailable)
  await assert.rejects(send(recipient, 'login', '123456', signal, Date.now() - 1), unavailable)
  await assert.rejects(send(recipient, 'login', '123456', AbortSignal.abort(), Date.now() + 6000), unavailable)
  assert.equal(create.mock.callCount(), 0)
})

test('accountMailer masks SMTP errors containing the subject without discarding a healthy pool', async t => {
  configureSmtp(t)
  const close = t.mock.fn()
  t.mock.method(nodemailer, 'createTransport', () => ({
    use() {},
    async sendMail(message: SendMailOptions) {
      if (message.subject?.includes('password reset')) throw new Error(`Rejected ${message.subject}`)
      return { accepted: [] }
    },
    close,
  }))
  const send = accountMailer()
  const { signal } = new AbortController()
  await assert.rejects(send(recipient, 'login', '123456', signal, Date.now() + 6000), unavailable)
  await assert.rejects(send(recipient, 'password_reset', '123456', signal, Date.now() + 6000), unavailable)
  assert.equal(close.mock.callCount(), 0)
})

test('login delivery timeout defaults on invalid input and clamps integers inside the 20s BFF deadline', t => {
  setEnv(t, 'CUSTOMER_AUTH_LOGIN_OTP_DELIVERY_TIMEOUT_MS')
  for (const value of [undefined, '', ' ', '10000ms', '1.5', 'NaN', 'Infinity', '1e4', '9007199254740993']) {
    assert.equal(loginOtpDeliveryTimeoutMs(value), 15_000)
  }
  for (const value of ['-1', '0', '2999', '3000']) assert.equal(loginOtpDeliveryTimeoutMs(value), 3000)
  for (const value of ['18000', '18001', '999999']) assert.equal(loginOtpDeliveryTimeoutMs(value), 18_000)
  process.env.CUSTOMER_AUTH_LOGIN_OTP_DELIVERY_TIMEOUT_MS = ' 12000 '
  assert.equal(loginOtpDeliveryTimeoutMs(), 12_000)
})

function mockPool(t: TestContext, deliver: (message: SendMailOptions, n: number) => Promise<unknown>) {
  configureSmtp(t)
  const options: SMTPPoolOptions[] = []
  const close = t.mock.fn()
  const warn = t.mock.method(console, 'warn', () => {})
  const messages: SendMailOptions[] = []
  t.mock.method(nodemailer, 'createTransport', (opts: SMTPPoolOptions) => {
    options.push(opts)
    return {
      use() {}, close,
      sendMail(message: SendMailOptions) {
        messages.push(message)
        return deliver(message, messages.length)
      },
    }
  })
  const send = (budget = 15_000, purpose: AccountOtpPurpose = 'login') =>
    accountMailer()(recipient, purpose, '008705', new AbortController().signal, Date.now() + budget)
  return { options, messages, send, close, warn }
}

test('two login requests share a pool, password changes and explicit resets retire it', async t => {
  const { send, close, options } = mockPool(t, async () => ({ accepted: [recipient] }))
  await send()
  await send()
  assert.equal(options.length, 1)
  const pool = options[0]
  assert.equal(pool.pool, true)
  assert.equal(pool.maxConnections, 3)
  assert.equal(pool.maxMessages, 50)
  assert.equal(pool.maxRequeues, 0)
  assert.equal(pool.rateLimit, undefined)
  assert.equal(pool.requireTLS, true)
  process.env.PAID_SMTP_PASSWORD = 'another-password'
  await send()
  assert.equal(options.length, 2)
  assert.equal(close.mock.callCount(), 1)
  resetAccountEmailTransporterForTests()
  await send()
  assert.equal(options.length, 3)
  assert.equal(close.mock.callCount(), 2)
})

test('one transient failure on a reused pool retries once on a fresh connection within the same deadline', async t => {
  const { send, close, options, warn, messages } = mockPool(t, async (_, n) => {
    if (n === 2) throw Object.assign(new Error('Connection closed unexpectedly'), { code: 'ECONNRESET', command: 'CONN' })
    return { accepted: [recipient] }
  })
  await send()
  await send()
  assert.equal(messages.length, 3)
  assert.equal(messages[1].subject, messages[2].subject)
  assert.equal(options.length, 2)
  assert.equal(close.mock.callCount(), 1)
  assert.equal(warn.mock.callCount(), 1)
  assert.equal(warn.mock.calls[0].arguments[0].reused_pool, true)
  assert.equal(warn.mock.calls[0].arguments[0].error_code, 'ECONNRESET')
})

test('replacing a stale pool lets unrelated deliveries drain before closing it', async t => {
  let release!: () => void
  const busy = new Promise<void>(resolve => { release = resolve })
  const { send, close, options } = mockPool(t, async (_, n) => {
    if (n === 1) await busy
    if (n === 2) throw Object.assign(new Error(), { code: 'EPIPE' })
    return { accepted: [recipient] }
  })
  const first = send()
  await send()
  assert.equal(options.length, 2)
  assert.equal(close.mock.callCount(), 0)
  release()
  await first
  assert.equal(close.mock.callCount(), 1)
  await send()
  assert.equal(options.length, 2)
})

test('a fresh pool failure cannot trigger a third attempt or retry reset messages', async t => {
  const { send, messages, options, warn } = mockPool(t, async () => {
    throw Object.assign(new Error('Greeting never received'), { code: 'ETIMEDOUT' })
  })
  await assert.rejects(send(), unavailable)
  assert.equal(messages.length, 2)
  assert.equal(options.length, 2)
  assert.deepEqual(warn.mock.calls.map(c => c.arguments[0].attempt), [1, 2])
  await assert.rejects(send(3499), unavailable)
  await assert.rejects(send(20_000, 'password_reset'), unavailable)
  await assert.rejects(send(6000, 'set_password'), unavailable)
  assert.equal(messages.length, 5)
})

test('auth failures, refused recipients, accepted or uncertain sends are never retried or logged verbatim', async t => {
  const failures = [
    { code: 'EAUTH', responseCode: 535 }, { code: 'ECONNECTION', responseCode: 535 },
    { code: 'ESOCKET', responseCode: 550 }, { code: 'ETIMEDOUT', command: 'DATA' },
    { code: 'EPIPE', accepted: [recipient] }, { code: 'ECONNRESET', rejected: [recipient] },
    { code: recipient, responseCode: 123456 },
  ]
  const { send, warn, messages } = mockPool(t, async (message, n) => {
    throw Object.assign(new Error(recipient + message.subject + message.text + process.env.PAID_SMTP_PASSWORD), failures[n-1])
  })
  for (const _ of failures) await assert.rejects(send(), unavailable)
  assert.equal(messages.length, failures.length)
  const records = warn.mock.calls.map(c => c.arguments)
  assert.deepEqual(records[0], [{
    kind: 'login_otp', error_code: 'EAUTH', smtp_response_code: 535, attempt: 1,
    elapsed_ms: records[0][0].elapsed_ms, reused_pool: false, timeout_budget_ms: records[0][0].timeout_budget_ms,
  }])
  assert.equal(records.at(-1)![0].error_code, 'UNKNOWN')
  assert.equal(records.at(-1)![0].smtp_response_code, null)
  assert.doesNotMatch(JSON.stringify(records), /@|008705|123456|test|verification code|<html/i)
})

test('a hung second send is aborted at the original deadline, even if the transport ignores the signal', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const { send, messages, warn } = mockPool(t, async (_, n) => {
    if (n === 1) {
      t.mock.timers.tick(10_000)
      throw Object.assign(new Error(recipient), { code: 'ETIMEDOUT' })
    }
    return new Promise(() => {})
  })
  const pending = assert.rejects(send(), unavailable)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(messages.length, 2)
  t.mock.timers.tick(4999)
  assert.equal(messages[1].signal?.aborted, false)
  t.mock.timers.tick(1)
  await pending
  assert.equal(messages[1].signal?.aborted, true)
  assert.deepEqual(warn.mock.calls[1].arguments, [{
    kind: 'login_otp', error_code: 'ETIMEDOUT', smtp_response_code: null, attempt: 2,
    elapsed_ms: 15000, reused_pool: false, timeout_budget_ms: 15000,
  }])
})

test('real SMTP pool retries a stale connection before DATA but never replays a lost final acknowledgement', async t => {
  configureSmtp(t)
  t.mock.method(console, 'warn', () => {})
  let connections = 0
  let envelopes = 0
  let bodies = 0
  const server = createServer(socket => {
    connections++
    socket.setEncoding('utf8')
    socket.write('220 localhost ESMTP\r\n')
    let pending = ''
    let data = false
    socket.on('data', chunk => {
      pending += chunk
      while (pending.includes('\r\n')) {
        const line = pending.slice(0, pending.indexOf('\r\n'))
        pending = pending.slice(line.length + 2)
        if (data) {
          if (line !== '.') continue
          data = false
          if (++bodies === 3) return socket.destroy()
          socket.write('250 queued\r\n')
        } else if (line.startsWith('MAIL FROM') && ++envelopes === 2) {
          return socket.destroy()
        } else if (line === 'DATA') {
          data = true
          socket.write('354 continue\r\n')
        } else socket.write('250 localhost\r\n')
      }
    })
  })
  server.listen(0, '127.0.0.1')
  t.after(() => { server.close() })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const create = nodemailer.createTransport
  t.mock.method(nodemailer, 'createTransport', (options: SMTPPoolOptions) => create({
    ...options, host: '127.0.0.1', port: address.port, secure: false, requireTLS: false, auth: undefined,
  }))
  const send = () => accountMailer()(recipient, 'login', '008705', new AbortController().signal, Date.now() + 8000)
  await send()
  await send()
  assert.equal(connections, 2)
  assert.equal(bodies, 2)
  await assert.rejects(send(), unavailable)
  assert.equal(connections, 2)
  assert.equal(envelopes, 4)
  assert.equal(bodies, 3)
})

test('accountSmtpSettings falls back to PAID_SMTP_* when unset and inherits unset host/port/secure when configured', () => {
  const paidEnv: NodeJS.ProcessEnv = {
    PAID_SMTP_HOST: 'smtp.paid.invalid', PAID_SMTP_PORT: '587', PAID_SMTP_SECURE: 'false',
    PAID_SMTP_USER: 'orders@365d4u.com', PAID_SMTP_PASSWORD: 'paid-password', PAID_SMTP_FROM: 'orders@365d4u.com',
  }
  assert.deepEqual(accountSmtpSettings(paidEnv), paidSmtpSettings(paidEnv))
  assert.deepEqual(accountSmtpSettings({
    ...paidEnv, ACCOUNT_SMTP_HOST: '', ACCOUNT_SMTP_PORT: '   ', ACCOUNT_SMTP_SECURE: '',
    ACCOUNT_SMTP_USER: '', ACCOUNT_SMTP_PASSWORD: '', ACCOUNT_SMTP_FROM: '',
  }), paidSmtpSettings(paidEnv))

  const sharedHost = accountSmtpSettings({
    ...paidEnv, ACCOUNT_SMTP_USER: 'noreply@365d4u.com', ACCOUNT_SMTP_PASSWORD: 'otp-password',
    ACCOUNT_SMTP_FROM: 'noreply@365d4u.com',
  })
  assert.deepEqual(sharedHost?.from, { name: '365D4U', address: 'noreply@365d4u.com' })
  assert.equal(sharedHost?.options.host, 'smtp.paid.invalid')
  assert.equal(sharedHost?.options.port, 587)
  assert.equal(sharedHost?.options.secure, false)
  assert.deepEqual(sharedHost?.options.auth, { user: 'noreply@365d4u.com', pass: 'otp-password' })
  assert.equal(paidSmtpSettings(paidEnv)?.from.address, 'orders@365d4u.com')

  const defaultPortAndSecure = accountSmtpSettings({
    PAID_SMTP_HOST: 'smtp.paid.invalid',
    ACCOUNT_SMTP_USER: 'noreply@365d4u.com', ACCOUNT_SMTP_PASSWORD: 'otp-password',
    ACCOUNT_SMTP_FROM: 'noreply@365d4u.com',
  })
  assert.equal(defaultPortAndSecure?.options.host, 'smtp.paid.invalid')
  assert.equal(defaultPortAndSecure?.options.port, 465)
  assert.equal(defaultPortAndSecure?.options.secure, true)

  const standalone = accountSmtpSettings({
    ACCOUNT_SMTP_HOST: 'smtp.otp.invalid', ACCOUNT_SMTP_PORT: '2465', ACCOUNT_SMTP_SECURE: 'true',
    ACCOUNT_SMTP_USER: 'noreply@365d4u.com', ACCOUNT_SMTP_PASSWORD: 'otp-password',
    ACCOUNT_SMTP_FROM: 'noreply@365d4u.com',
  })
  assert.equal(standalone?.options.host, 'smtp.otp.invalid')
  assert.equal(standalone?.options.port, 2465)
  assert.equal(standalone?.options.secure, true)
  assert.equal(paidSmtpSettings({ ACCOUNT_SMTP_HOST: 'smtp.otp.invalid', ACCOUNT_SMTP_USER: 'u', ACCOUNT_SMTP_PASSWORD: 'p', ACCOUNT_SMTP_FROM: 'a@b.test' }), null)

  // Partial ACCOUNT_SMTP_* fails closed instead of mixing credentials with PAID_SMTP_*.
  assert.equal(accountSmtpSettings({ ...paidEnv, ACCOUNT_SMTP_USER: 'noreply@365d4u.com', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), null)
  assert.equal(accountSmtpSettings({ ACCOUNT_SMTP_USER: 'noreply@365d4u.com', ACCOUNT_SMTP_PASSWORD: 'otp-password', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), null)
})

test('accountMailer and order mailers use isolated credentials, senders and transports when ACCOUNT_SMTP_* is configured', async t => {
  configureSmtp(t)
  setEnv(t, 'PAID_SMTP_HOST', 'smtp.shared.invalid')
  setEnv(t, 'PAID_SMTP_PORT', '465')
  setEnv(t, 'PAID_SMTP_SECURE', 'true')
  setEnv(t, 'PAID_SMTP_USER', 'orders@365d4u.com')
  setEnv(t, 'PAID_SMTP_PASSWORD', 'orders-secret')
  setEnv(t, 'PAID_SMTP_FROM', 'orders@365d4u.com')
  setEnv(t, 'CUSTOM_ORDER_EMAIL_ENABLED', 'true')
  setEnv(t, 'CUSTOM_STOREFRONT_URL', 'https://www.365d4u.com')

  const transports: { options: SMTPPoolOptions; closed: number; messages: SendMailOptions[] }[] = []
  t.mock.method(nodemailer, 'createTransport', (options: SMTPPoolOptions) => {
    const entry = { options, closed: 0, messages: [] as SendMailOptions[] }
    transports.push(entry)
    return {
      use() {},
      close() { entry.closed++ },
      async sendMail(message: SendMailOptions) {
        entry.messages.push(message)
        const address = typeof message.to === 'string'
          ? message.to
          : (message.to as { address?: string } | undefined)?.address ?? recipient
        return { accepted: [address], messageId: message.messageId ?? '<ok>' }
      },
    }
  })

  const { signal } = new AbortController()
  // 1) Without ACCOUNT_SMTP_*, OTP falls back to PAID_SMTP_*.
  await accountMailer()(recipient, 'login', '008705', signal, Date.now() + 6000)
  assert.equal(transports.length, 1)
  assert.deepEqual(transports[0].options.auth, { user: 'orders@365d4u.com', pass: 'orders-secret' })
  assert.deepEqual(transports[0].messages[0].from, { name: '365D4U', address: 'orders@365d4u.com' })

  // 2) Configure independent ACCOUNT_SMTP_* credentials and sender (inheriting shared host/port/secure).
  setEnv(t, 'ACCOUNT_SMTP_USER', 'noreply@365d4u.com')
  setEnv(t, 'ACCOUNT_SMTP_PASSWORD', 'noreply-secret')
  setEnv(t, 'ACCOUNT_SMTP_FROM', 'noreply@365d4u.com')

  await accountMailer()(recipient, 'login', '008705', signal, Date.now() + 6000)
  assert.equal(transports.length, 2)
  assert.equal(transports[0].closed, 1)
  assert.equal(transports[1].options.host, 'smtp.shared.invalid')
  assert.equal(transports[1].options.port, 465)
  assert.equal(transports[1].options.secure, true)
  assert.equal(transports[1].options.pool, true)
  assert.deepEqual(transports[1].options.auth, { user: 'noreply@365d4u.com', pass: 'noreply-secret' })
  assert.deepEqual(transports[1].messages[0].from, { name: '365D4U', address: 'noreply@365d4u.com' })
  assert.ok(String(transports[1].messages[0].html).includes('support@365d4u.com'))

  // 3) Order / payment outbox mail still uses PAID_SMTP_* and creates its own non-pooled transport.
  await sendOutboxMail({ subject: 'Order paid', html: '<p>Paid</p>', text: 'Paid', messageId: '<ord-1@365d4u.com>' }, recipient)
  assert.equal(transports.length, 3)
  assert.equal(transports[2].options.pool, undefined)
  assert.deepEqual(transports[2].options.auth, { user: 'orders@365d4u.com', pass: 'orders-secret' })
  assert.deepEqual(transports[2].messages[0].from, { name: '365D4U', address: 'orders@365d4u.com' })
  assert.equal(transports[2].closed, 1)

  // 4) Custom order mail also uses PAID_SMTP_* (from + replyTo) and never reuses the OTP pool.
  const sendCustom = customEmailSender(process.env, nodemailer.createTransport)!
  await sendCustom('custom-1', {
    recipient, currency_code: 'usd',
    items: [{ order_id: 'co_1', order_no: 'C1', label: 'Ring', amount_cents: 1000, total_paid_cents: 1000, grand_total_cents: 2000, stage: 1 }],
  })
  assert.equal(transports.length, 4)
  assert.equal(transports[3].options.pool, undefined)
  assert.deepEqual(transports[3].options.auth, { user: 'orders@365d4u.com', pass: 'orders-secret' })
  assert.deepEqual(transports[3].messages[0].from, { name: '365D4U', address: 'orders@365d4u.com' })
  assert.equal(transports[3].messages[0].replyTo, 'orders@365d4u.com')
  assert.equal(transports[3].closed, 1)

  // 5) Subsequent OTP send reuses ONLY the ACCOUNT_SMTP_* pool (transports[1]), never transports[2] or [3].
  await accountMailer()(recipient, 'login', '008705', signal, Date.now() + 6000)
  assert.equal(transports.length, 4)
  assert.equal(transports[1].messages.length, 2)
  assert.equal(transports[1].closed, 0)
})

test('paidSmtpSettings and accountSmtpSettings support passwordless IP-allowlisted TLS relay while guarding against partial credentials', () => {
  const relayEnv: NodeJS.ProcessEnv = {
    PAID_SMTP_HOST: 'smtp-relay.gmail.com', PAID_SMTP_PORT: '587', PAID_SMTP_SECURE: 'false',
    PAID_SMTP_USER: '', PAID_SMTP_PASSWORD: '', PAID_SMTP_FROM: 'orders@365d4u.com',
  }
  const paidRelay = paidSmtpSettings(relayEnv)
  assert.ok(paidRelay)
  assert.deepEqual(paidRelay.from, { name: '365D4U', address: 'orders@365d4u.com' })
  assert.equal(paidRelay.options.host, 'smtp-relay.gmail.com')
  assert.equal(paidRelay.options.port, 587)
  assert.equal(paidRelay.options.secure, false)
  assert.equal(paidRelay.options.requireTLS, true)
  assert.equal(paidRelay.options.name, '365d4u.com')
  assert.equal('auth' in paidRelay.options, false)
  assert.equal(paidRelay.options.auth, undefined)

  // Explicit EHLO override and non-FQDN from fallback.
  assert.equal(paidSmtpSettings({ ...relayEnv, PAID_SMTP_EHLO_NAME: ' relay.365d4u.com ' })?.options.name, 'relay.365d4u.com')
  const nonFqdn = paidSmtpSettings({ ...relayEnv, PAID_SMTP_FROM: 'orders@localhost' })
  assert.ok(nonFqdn)
  assert.equal('name' in nonFqdn.options, false)

  // Trimmed empty host or from fails closed.
  assert.equal(paidSmtpSettings({ ...relayEnv, PAID_SMTP_HOST: '   ' }), null)
  assert.equal(paidSmtpSettings({ ...relayEnv, PAID_SMTP_FROM: '   ' }), null)

  // Half-configured PAID_SMTP_USER / PAID_SMTP_PASSWORD fails closed.
  assert.equal(paidSmtpSettings({ ...relayEnv, PAID_SMTP_USER: 'orders@365d4u.com', PAID_SMTP_PASSWORD: '' }), null)
  assert.equal(paidSmtpSettings({ ...relayEnv, PAID_SMTP_USER: '   ', PAID_SMTP_PASSWORD: 'secret' }), null)

  // Scenario 1: all ACCOUNT_SMTP_* empty -> falls back to passwordless PAID_SMTP_*.
  assert.deepEqual(accountSmtpSettings(relayEnv), paidRelay)
  assert.deepEqual(accountSmtpSettings({
    ...relayEnv, ACCOUNT_SMTP_HOST: ' ', ACCOUNT_SMTP_PORT: '', ACCOUNT_SMTP_SECURE: '',
    ACCOUNT_SMTP_USER: '', ACCOUNT_SMTP_PASSWORD: '', ACCOUNT_SMTP_FROM: ' ',
  }), paidRelay)

  // Scenario 2: passwordless relay with separate ACCOUNT_SMTP_FROM inherits host/port/secure/ehlo and omits auth.
  const accountRelay = accountSmtpSettings({
    ...relayEnv, PAID_SMTP_EHLO_NAME: 'mail.365d4u.com', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com',
  })
  assert.ok(accountRelay)
  assert.deepEqual(accountRelay.from, { name: '365D4U', address: 'noreply@365d4u.com' })
  assert.equal(accountRelay.options.host, 'smtp-relay.gmail.com')
  assert.equal(accountRelay.options.port, 587)
  assert.equal(accountRelay.options.secure, false)
  assert.equal(accountRelay.options.requireTLS, true)
  assert.equal(accountRelay.options.name, 'mail.365d4u.com')
  assert.equal('auth' in accountRelay.options, false)

  // Scenario 3 (Item 920 red line): inheriting an authenticated PAID_SMTP_HOST without ACCOUNT_SMTP credentials fails closed.
  const paidAuthEnv: NodeJS.ProcessEnv = {
    PAID_SMTP_HOST: 'smtp.gmail.com', PAID_SMTP_PORT: '465', PAID_SMTP_SECURE: 'true',
    PAID_SMTP_USER: 'orders@365d4u.com', PAID_SMTP_PASSWORD: 'paid-password', PAID_SMTP_FROM: 'orders@365d4u.com',
  }
  assert.equal(accountSmtpSettings({ ...paidAuthEnv, ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), null)
  assert.equal(accountSmtpSettings({
    ...paidAuthEnv, ACCOUNT_SMTP_USER: '', ACCOUNT_SMTP_PASSWORD: '', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com',
  }), null)

  // Independent ACCOUNT_SMTP_HOST override to a passwordless relay works even when PAID_SMTP_* uses auth.
  const independentRelay = accountSmtpSettings({
    ...paidAuthEnv, ACCOUNT_SMTP_HOST: 'smtp-relay.gmail.com', ACCOUNT_SMTP_PORT: '587',
    ACCOUNT_SMTP_SECURE: 'false', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com',
  })
  assert.ok(independentRelay)
  assert.equal(independentRelay.options.host, 'smtp-relay.gmail.com')
  assert.equal('auth' in independentRelay.options, false)

  // Scenario 4: half-configured ACCOUNT_SMTP credentials fail closed under both relay and auth primary channels.
  assert.equal(accountSmtpSettings({ ...relayEnv, ACCOUNT_SMTP_USER: 'noreply@365d4u.com', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), null)
  assert.equal(accountSmtpSettings({ ...relayEnv, ACCOUNT_SMTP_PASSWORD: 'otp-password', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), null)
  assert.equal(accountSmtpSettings({ ...paidAuthEnv, ACCOUNT_SMTP_PASSWORD: 'otp-password', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), null)

  // Scenario 5: independent authenticated ACCOUNT_SMTP_* overrides passwordless relay when both user and pass are set.
  const accountAuth = accountSmtpSettings({
    ...relayEnv, ACCOUNT_SMTP_USER: 'noreply@365d4u.com', ACCOUNT_SMTP_PASSWORD: 'otp-password',
    ACCOUNT_SMTP_FROM: 'noreply@365d4u.com',
  })
  assert.ok(accountAuth)
  assert.deepEqual(accountAuth.options.auth, { user: 'noreply@365d4u.com', pass: 'otp-password' })
  assert.equal(accountAuth.from.address, 'noreply@365d4u.com')
})

test('passwordless TLS relay isolates OTP pools by sender and auth mode without leaking diagnostics', async t => {
  configureSmtp(t)
  setEnv(t, 'PAID_SMTP_HOST', 'smtp-relay.gmail.com')
  setEnv(t, 'PAID_SMTP_PORT', '587')
  setEnv(t, 'PAID_SMTP_SECURE', 'false')
  setEnv(t, 'PAID_SMTP_USER', '')
  setEnv(t, 'PAID_SMTP_PASSWORD', '')
  setEnv(t, 'PAID_SMTP_FROM', 'orders@365d4u.com')
  setEnv(t, 'CUSTOM_ORDER_EMAIL_ENABLED', 'true')
  setEnv(t, 'CUSTOM_STOREFRONT_URL', 'https://www.365d4u.com')

  const transports: { options: SMTPPoolOptions; closed: number; messages: SendMailOptions[] }[] = []
  let failNext = false
  const warn = t.mock.method(console, 'warn', () => {})
  t.mock.method(nodemailer, 'createTransport', (options: SMTPPoolOptions) => {
    const entry = { options, closed: 0, messages: [] as SendMailOptions[] }
    transports.push(entry)
    return {
      use() {},
      close() { entry.closed++ },
      async sendMail(message: SendMailOptions) {
        if (failNext) {
          failNext = false
          throw Object.assign(new Error(`550 5.7.1 IP not allowed ${recipient}`), { code: 'EENVELOPE', responseCode: 550 })
        }
        entry.messages.push(message)
        const address = typeof message.to === 'string'
          ? message.to
          : (message.to as { address?: string } | undefined)?.address ?? recipient
        return { accepted: [address], messageId: message.messageId ?? '<relay-ok>' }
      },
    }
  })

  const { signal } = new AbortController()
  // 1) Fallback to passwordless PAID_SMTP_* (orders@).
  await accountMailer()(recipient, 'login', '008705', signal, Date.now() + 6000)
  assert.equal(transports.length, 1)
  assert.equal('auth' in transports[0].options, false)
  assert.equal(transports[0].options.requireTLS, true)
  assert.equal(transports[0].options.name, '365d4u.com')
  assert.deepEqual(transports[0].messages[0].from, { name: '365D4U', address: 'orders@365d4u.com' })

  // 2) Separate sender ACCOUNT_SMTP_FROM=noreply@365d4u.com gets a distinct SHA-256 pool key and retires the old pool.
  setEnv(t, 'ACCOUNT_SMTP_FROM', 'noreply@365d4u.com')
  await accountMailer()(recipient, 'login', '008705', signal, Date.now() + 6000)
  assert.equal(transports.length, 2)
  assert.equal(transports[0].closed, 1)
  assert.equal('auth' in transports[1].options, false)
  assert.deepEqual(transports[1].messages[0].from, { name: '365D4U', address: 'noreply@365d4u.com' })

  // 3) Order outbox and custom order mailers send without auth using orders@365d4u.com.
  await sendOutboxMail({ subject: 'Order paid', html: '<p>Paid</p>', text: 'Paid', messageId: '<ord-relay@365d4u.com>' }, recipient)
  assert.equal(transports.length, 3)
  assert.equal('auth' in transports[2].options, false)
  assert.deepEqual(transports[2].messages[0].from, { name: '365D4U', address: 'orders@365d4u.com' })

  const sendCustom = customEmailSender(process.env, nodemailer.createTransport)!
  await sendCustom('custom-relay', {
    recipient, currency_code: 'usd',
    items: [{ order_id: 'co_2', order_no: 'C2', label: 'Band', amount_cents: 500, total_paid_cents: 500, grand_total_cents: 1000, stage: 1 }],
  })
  assert.equal(transports.length, 4)
  assert.equal('auth' in transports[3].options, false)
  assert.deepEqual(transports[3].messages[0].from, { name: '365D4U', address: 'orders@365d4u.com' })

  // 4) Switching from passwordless relay to authenticated ACCOUNT_SMTP_* changes the pool hash key.
  setEnv(t, 'ACCOUNT_SMTP_USER', 'noreply@365d4u.com')
  setEnv(t, 'ACCOUNT_SMTP_PASSWORD', 'otp-secret')
  await accountMailer()(recipient, 'login', '008705', signal, Date.now() + 6000)
  assert.equal(transports.length, 5)
  assert.equal(transports[1].closed, 1)
  assert.deepEqual(transports[4].options.auth, { user: 'noreply@365d4u.com', pass: 'otp-secret' })

  // 5) Structured error logging without auth never throws or leaks recipient/details.
  setEnv(t, 'ACCOUNT_SMTP_USER', '')
  setEnv(t, 'ACCOUNT_SMTP_PASSWORD', '')
  failNext = true
  await assert.rejects(accountMailer()(recipient, 'login', '008705', signal, Date.now() + 6000), unavailable)
  assert.equal(warn.mock.callCount(), 1)
  assert.equal(warn.mock.calls[0].arguments[0].error_code, 'EENVELOPE')
  assert.equal(warn.mock.calls[0].arguments[0].smtp_response_code, 550)
  assert.doesNotMatch(JSON.stringify(warn.mock.calls[0].arguments), /customer@example\.test|IP not allowed/i)
})
