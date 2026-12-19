import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import nodemailer, { type SendMailOptions } from 'nodemailer'
import { accountMailer } from '../src/adapters/account-email'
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
const help = '365d4u.com & custom365d.com are the same brand · Need help? support@custom365d.com'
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
    assert.ok(withoutTags.includes(help.replace('&', '&amp;')))
    assert.match(html, /href="mailto:support@custom365d\.com"/)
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
  const env = {
    PAID_SMTP_HOST: 'smtp.invalid', PAID_SMTP_USER: 'test', PAID_SMTP_PASSWORD: 'test', PAID_SMTP_FROM: 'sender@example.test',
  }
  for (const [key, value] of Object.entries(env)) setEnv(t, key, value)
}

test('accountMailer composes UTF-8 multipart/alternative without attachments for all purposes', async t => {
  configureSmtp(t)
  // Compile the captured messages entirely in memory, with no SMTP connection.
  const stream = nodemailer.createTransport({ streamTransport: true, buffer: true })
  t.after(() => stream.close())
  const messages: SendMailOptions[] = []
  const close = t.mock.fn()
  t.mock.method(nodemailer, 'createTransport', () => ({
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
      ...renderAccountEmail(purpose, '008705'), signal,
      from: { name: '365D4U', address: 'sender@example.test' }, to: { name: '', address: recipient },
    })
    const raw = (await stream.sendMail(message)).message.toString()
    assert.deepEqual(raw.match(/^Content-Type: [^;\r\n]+/gim), [
      'Content-Type: multipart/alternative', 'Content-Type: text/plain', 'Content-Type: text/html',
    ])
    assert.match(raw, /^Content-Type: text\/plain; charset=utf-8[\s\S]*^Content-Type: text\/html; charset=utf-8/im)
    assert.doesNotMatch(raw, /^Content-(?:Disposition|ID):|cid:/im)
  }
  assert.equal(close.mock.callCount(), scenarios.length)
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

test('accountMailer closes transports on rejection and masks SMTP errors containing the subject', async t => {
  configureSmtp(t)
  const close = t.mock.fn()
  t.mock.method(nodemailer, 'createTransport', () => ({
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
  assert.equal(close.mock.callCount(), 2)
})
