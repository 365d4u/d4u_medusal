import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import express from 'express'
import type { MedusaRequest, MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { POST } from '../src/api/store/sms-consent/route'
import { readSmsConsent } from '../src/lib/sms-consent-http'
import { accountIp } from '../src/lib/account-rate-limit'
import { allowsStaffRequest } from '../src/lib/staff-access'
import { redactWooUrl, registerWooLogRedaction } from '../src/lib/woocommerce-logging'
import { Migration20261220210000 } from '../src/modules/sms-consent/migrations/Migration20261220210000'
import {
  SMS_CONSENT_COPY_VERSION, SMS_CONSENT_ERRORS, SMS_CONSENT_PHONE_REQUIRED_MESSAGE,
  SMS_CONSENT_SUCCESS_WITHOUT_SMS, SMS_CONSENT_SUCCESS_WITH_SMS,
} from '../src/shared/contracts'

const path = '/store/sms-consent'
const admin = '/admin/sms-consent-submissions'

test('the consent IP comes from the socket or the first untrusted hop behind the configured BFF', () => {
  const req = { socket: { remoteAddress: '::ffff:127.0.0.1' },
    headers: { 'x-forwarded-for': '192.0.2.2, ::ffff:198.51.100.1, 127.0.0.2' } } as unknown as MedusaRequest
  assert.equal(accountIp(req, ''), '127.0.0.1')
  assert.equal(accountIp(req, '127.0.0.1'), '127.0.0.2')
  assert.equal(accountIp(req, '127.0.0.1,127.0.0.2'), '198.51.100.1')
  req.headers['x-forwarded-for'] = '192.0.2.2, malformed'
  assert.equal(accountIp(req, '127.0.0.1'), '127.0.0.1')
})

test('existing staff page grants cannot read private submissions', () => {
  const grant = { enabled: true, super_admin: false, pages: ['customers', 'orders', 'tracking'],
    create_invoices: false, manage_payment_limit: false }
  assert.equal(allowsStaffRequest(grant, 'GET', admin), false)
  assert.equal(allowsStaffRequest({ ...grant, super_admin: true }, 'GET', admin), true)
})

test('a decoy never resolves the module and a storage error never returns SQL or contact details', async () => {
  const res = { status(status: number) { return { json: (body: unknown) => ({ status, body }) } } } as unknown as MedusaResponse
  let resolves = 0
  const req = { body: { company: 'robot' }, headers: {}, scope: { resolve() {
    resolves++
    return { record() { throw new Error('INSERT ... private@example.test') } }
  } } } as unknown as MedusaStoreRequest
  assert.deepEqual(await POST(req, res), { status: 201, body: { ok: true, id: null, sms_consent: false,
    consent_copy_version: SMS_CONSENT_COPY_VERSION, message: SMS_CONSENT_SUCCESS_WITHOUT_SMS } })
  assert.equal(resolves, 0)
  req.body = { first_name: 'A', last_name: 'B', phone: '1234567', email: 'private@example.test', terms_accepted: true }
  assert.deepEqual(await POST(req, res), { status: 503, body: {
    code: 'SUBMISSION_UNAVAILABLE', message: 'Unable to save your submission. Please try again.',
  } })
  assert.equal(resolves, 1)
})

test('store POST allows email-only submissions with null phone and enforces phone only on SMS opt-in', async () => {
  const res = { status(status: number) { return { json: (body: unknown) => ({ status, body }) } } } as unknown as MedusaResponse
  const recorded: unknown[] = []
  const makeReq = (body: unknown) => ({
    body,
    headers: { 'user-agent': 'test-agent' },
    socket: { remoteAddress: '127.0.0.1' },
    scope: {
      resolve() {
        return {
          async record(input: unknown) {
            recorded.push(input)
            return `smsconsent_${recorded.length}`
          },
        }
      },
    },
  }) as unknown as MedusaStoreRequest

  // Email-only without phone or SMS consent succeeds
  assert.deepEqual(
    await POST(makeReq({ first_name: 'Ana', last_name: 'Chen', email: 'Ana@Example.com' }), res),
    {
      status: 201,
      body: {
        ok: true,
        id: 'smsconsent_1',
        sms_consent: false,
        consent_copy_version: SMS_CONSENT_COPY_VERSION,
        message: SMS_CONSENT_SUCCESS_WITHOUT_SMS,
      },
    }
  )
  assert.deepEqual(recorded[0], {
    first_name: 'Ana',
    last_name: 'Chen',
    phone: null,
    phone_normalized: null,
    email: 'ana@example.com',
    sms_consent: false,
    terms_accepted: true,
    source_url: '/sms-consent',
  })

  // SMS opt-in without phone is rejected with clear SMS-specific phone prompt
  assert.deepEqual(
    await POST(makeReq({ first_name: 'Ana', last_name: 'Chen', email: 'ana@example.com', sms_consent: true }), res),
    {
      status: 400,
      body: { code: 'INVALID_PHONE', message: SMS_CONSENT_PHONE_REQUIRED_MESSAGE },
    }
  )

  // SMS opt-in with valid phone succeeds
  assert.deepEqual(
    await POST(
      makeReq({
        first_name: 'Ana',
        last_name: 'Chen',
        email: 'ana@example.com',
        phone: '+1 (212) 555-0142',
        sms_consent: true,
        terms_accepted: true,
      }),
      res
    ),
    {
      status: 201,
      body: {
        ok: true,
        id: 'smsconsent_2',
        sms_consent: true,
        consent_copy_version: SMS_CONSENT_COPY_VERSION,
        message: SMS_CONSENT_SUCCESS_WITH_SMS,
      },
    }
  )

  // Unchecked and checked SMS with malformed phones (letters, extensions, misplaced plus) are rejected without calling record()
  const countBeforeInvalidPhones = recorded.length
  for (const badPhone of ['123', '212abc5550142', '+1 212 555 0142 ext 9', '123+4567890']) {
    assert.deepEqual(
      await POST(makeReq({ first_name: 'Ana', last_name: 'Chen', email: 'ana@example.com', phone: badPhone, sms_consent: false }), res),
      {
        status: 400,
        body: { code: 'INVALID_PHONE', message: SMS_CONSENT_ERRORS.INVALID_PHONE },
      }
    )
    assert.deepEqual(
      await POST(makeReq({ first_name: 'Ana', last_name: 'Chen', email: 'ana@example.com', phone: badPhone, sms_consent: true }), res),
      {
        status: 400,
        body: { code: 'INVALID_PHONE', message: SMS_CONSENT_PHONE_REQUIRED_MESSAGE },
      }
    )
  }
  assert.equal(recorded.length, countBeforeInvalidPhones)

  // Missing email is rejected
  assert.deepEqual(
    await POST(makeReq({ first_name: 'Ana', last_name: 'Chen', phone: '+1 212 555 0142', sms_consent: false }), res),
    {
      status: 400,
      body: { code: 'MISSING_REQUIRED_FIELDS', message: SMS_CONSENT_ERRORS.MISSING_REQUIRED_FIELDS },
    }
  )

  // Non-destructive migration drops NOT NULL on phone columns and keeps down() safe
  const migration = new Migration20261220210000(null!, null!)
  await migration.up()
  assert.deepEqual(migration.getQueries().map(String), [
    'ALTER TABLE IF EXISTS "d4u_sms_consent_submission" ALTER COLUMN "phone" DROP NOT NULL, ALTER COLUMN "phone_normalized" DROP NOT NULL;',
  ])
  const rollback = new Migration20261220210000(null!, null!)
  await rollback.down()
  assert.deepEqual(rollback.getQueries(), [])
})

test('the parser accepts exactly 8 KiB, rejects one byte more and keeps malformed JSON out of responses', async t => {
  const app = express()
  app.post(path, readSmsConsent as express.RequestHandler, (_req, res) => res.sendStatus(204))
  const server = app.listen(0, '127.0.0.1')
  t.after(() => { server.close() })
  await once(server, 'listening')
  const addr = server.address()
  assert(addr && typeof addr !== 'string')
  const submit = (body: string) => fetch('http://127.0.0.1:' + addr.port + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body,
  })
  const payload = JSON.stringify({ data: '界' }).padEnd(8190)
  assert.equal(Buffer.byteLength(payload), 8192)
  assert.equal((await submit(payload)).status, 204)
  assert.equal((await submit(payload + ' ')).status, 413)
  const malformed = await submit('{"phone":private}')
  assert.equal(malformed.status, 400)
  assert.doesNotMatch(await malformed.text(), /private/)
})

test('production-style HTTP logs cover early auth errors without recording IP, search, user agent or referrer', async t => {
  registerWooLogRedaction()
  const morgan = require('morgan')
  const app = express()
  app.set('trust proxy', 1)
  const logs: string[] = []
  app.use(morgan((tokens, req, res) => JSON.stringify([
    req.ip, tokens.url(req, res), tokens.referrer(req, res), tokens['user-agent'](req, res),
  ]), { stream: { write: (line: string) => logs.push(line.trim()) } }))
  app.use((_req, res) => res.sendStatus(401))
  const server = app.listen(0, '127.0.0.1')
  t.after(() => { server.close() })
  await once(server, 'listening')
  const addr = server.address()
  assert(addr && typeof addr !== 'string')
  for (const url of [path, admin, '/other']) {
    const response = await fetch('http://127.0.0.1:' + addr.port + url + '?q=private', {
      headers: { 'x-forwarded-for': '192.0.2.3', 'user-agent': 'agent', referer: 'https://shop.test/private' },
    })
    await response.text()
    if (url !== '/other') {
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    }
  }
  assert.deepEqual(logs.map(line => JSON.parse(line)), [
    ['-', path, '-', '-'], ['-', admin, '-', '-'], ['192.0.2.3', '/other?q=private', 'https://shop.test/private', 'agent'],
  ])
  assert.equal(redactWooUrl('https://staff.test' + admin + '?q=private'), 'https://staff.test' + admin)
})
