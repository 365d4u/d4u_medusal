import { randomUUID } from 'node:crypto'
import { sign } from 'jsonwebtoken'
import { Modules } from '@medusajs/framework/utils'
import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { database } from '../../src/modules/payment-shared/security'
import { runD4uMigrations } from '../../src/lib/d4u-migrations'
import { Migration20261220150000 } from '../../src/modules/sms-consent/migrations/Migration20261220150000'
import { Migration20261220210000 } from '../../src/modules/sms-consent/migrations/Migration20261220210000'
import {
  SMS_CONSENT_CARRIER_DISCLOSURE, SMS_CONSENT_COPY_VERSION, SMS_CONSENT_ERRORS,
  SMS_CONSENT_ORDER_SUPPORT_COPY, SMS_CONSENT_OPTIONAL_DISCLAIMER, SMS_CONSENT_PHONE_REQUIRED_MESSAGE,
  SMS_CONSENT_TERMS_COPY, SMS_CONSENT_SUCCESS_WITH_SMS, SMS_CONSENT_SUCCESS_WITHOUT_SMS,
} from '../../src/shared/contracts'

jest.setTimeout(60000)
// The runner snapshots PostgreSQL before the first test and terminates open
// connections. Keep scheduled jobs out of that snapshot, even at a minute boundary.
const previousMode = process.env.MEDUSA_WORKER_MODE
beforeAll(() => { process.env.MEDUSA_WORKER_MODE = 'server' })
afterAll(() => {
  if (previousMode === undefined) delete process.env.MEDUSA_WORKER_MODE
  else process.env.MEDUSA_WORKER_MODE = previousMode
})

const env: Record<string, string> = {
  BUSINESS_ENVIRONMENT: 'test', STAFF_IAM_ENABLED: 'false', STAFF_ACCESS_ENABLED: 'false',
  CUSTOMER_AUTH_TRUSTED_PROXIES: '127.0.0.1,::1', PAID_NOTIFICATIONS_ENABLED: 'false', ANALYTICS_ZERNIO_ENABLED: 'false',
}

function expectPrivate(response: { headers: Record<string, unknown> }) {
  expect(response.headers['cache-control']).toBe('no-store')
  expect(response.headers['referrer-policy']).toBe('no-referrer')
}

medusaIntegrationTestRunner({
  env,
  testSuite: ({ api, getContainer, dbConfig }) => {
    env.DATABASE_URL = dbConfig.clientUrl
    afterEach(async () => { await database(dbConfig.clientUrl).end() })

    it('migrates, records guest choices, throttles even decoys and restricts searches to staff', async () => {
      const scope = getContainer()
      const db = database(dbConfig.clientUrl)
      await runD4uMigrations(db)
      const migrate = async (direction: 'up' | 'down') => {
        const classes = direction === 'up'
          ? [Migration20261220150000, Migration20261220210000]
          : [Migration20261220210000, Migration20261220150000]
        for (const MigrationClass of classes) {
          const migration = new MigrationClass(null!, null!)
          await migration[direction]()
          for (const sql of migration.getQueries()) await db.query(String(sql))
        }
      }
      // Check what Medusa migrated before exercising an idempotent re-run.
      const indexes = await db.query("SELECT indexname FROM pg_indexes WHERE tablename='d4u_sms_consent_submission'")
      expect(indexes.rows.map(row => row.indexname)).toEqual(expect.arrayContaining([
        'idx_sms_consent_phone_normalized', 'idx_sms_consent_created_at',
      ]))
      await migrate('up')
      const key = await scope.resolve(Modules.API_KEY).createApiKeys({ title: 'Consent', type: 'publishable', created_by: 'test' })
      const path = '/store/sms-consent'
      const adminPath = '/admin/sms-consent-submissions'
      const options = { validateStatus: () => true }
      const form = { first_name: ' Lina ', last_name: ' Chen ', email: ' Guest@Example.Test ', terms_accepted: true }
      const submit = async (ip: string, body: unknown) => {
        const response = await api.post(path, body, { ...options, headers: {
          'Content-Type': 'application/json', 'x-publishable-api-key': key.token,
          'x-forwarded-for': '192.0.2.123, ' + ip, 'user-agent': 'z'.repeat(600),
        } })
        expectPrivate(response)
        return response
      }
      const missingKey = await api.post(path, form, options)
      expect(missingKey.status).toBe(400)
      expectPrivate(missingKey)
      const yes = await submit('192.0.2.1', { ...form, phone: '+1 (212) 555-0142', sms_consent: true,
        source_url: 'https://store.test/sms-consent?email=private#secret', sms_form_version: SMS_CONSENT_COPY_VERSION })
      expect(yes.status).toBe(201)
      expect(yes.data).toEqual({ ok: true, id: expect.any(String), sms_consent: true,
        consent_copy_version: SMS_CONSENT_COPY_VERSION, message: SMS_CONSENT_SUCCESS_WITH_SMS })
      const no = await submit('192.0.2.2', { ...form, email: 'email-only@example.test' })
      expect(no.status).toBe(201)
      expect(no.data).toEqual({ ok: true, id: expect.any(String), sms_consent: false,
        consent_copy_version: SMS_CONSENT_COPY_VERSION, message: SMS_CONSENT_SUCCESS_WITHOUT_SMS })

      const copy = [
        SMS_CONSENT_ORDER_SUPPORT_COPY,
        SMS_CONSENT_CARRIER_DISCLOSURE,
        SMS_CONSENT_OPTIONAL_DISCLAIMER,
        SMS_CONSENT_TERMS_COPY,
      ].join('\n\n')
      const common = { first_name: 'Lina', last_name: 'Chen', terms_accepted: true, marketing_sms_consent: null,
        consent_copy_version: SMS_CONSENT_COPY_VERSION, consent_copy: copy, user_agent: 'z'.repeat(512),
        created_at: expect.any(Date), updated_at: expect.any(Date), deleted_at: null }
      const rows = async () => (await db.query('SELECT * FROM d4u_sms_consent_submission ORDER BY created_at')).rows
      expect(await rows()).toEqual([
        { ...common, id: yes.data.id, phone: '+1 (212) 555-0142', phone_normalized: '+12125550142', email: 'guest@example.test',
          ip_address: '192.0.2.1', sms_consent: true, source_url: 'https://store.test/sms-consent' },
        { ...common, id: no.data.id, phone: null, phone_normalized: null, email: 'email-only@example.test',
          ip_address: '192.0.2.2', sms_consent: false, source_url: '/sms-consent' },
      ])

      const invalid = [
        [{ first_name: '  ' }, 'MISSING_REQUIRED_FIELDS', SMS_CONSENT_ERRORS.MISSING_REQUIRED_FIELDS],
        [{ phone: '123+4567' }, 'INVALID_PHONE', SMS_CONSENT_ERRORS.INVALID_PHONE],
        [{ sms_consent: true }, 'INVALID_PHONE', SMS_CONSENT_PHONE_REQUIRED_MESSAGE],
        [{ email: 'bad' }, 'INVALID_EMAIL', SMS_CONSENT_ERRORS.INVALID_EMAIL],
        [{ terms_accepted: false }, 'TERMS_REQUIRED', SMS_CONSENT_ERRORS.TERMS_REQUIRED],
      ] as const
      for (const [fields, code, message] of invalid) {
        const response = await submit('192.0.2.3', { ...form, ...fields })
        expect(response.status).toBe(400)
        expect(response.data).toEqual({ code, message })
      }
      expect((await submit('192.0.2.3', form)).status).toBe(429)
      const malformed = await submit('192.0.2.4', '{"phone":')
      expect(malformed.status).toBe(400)
      expect(malformed.data.code).toBe('INVALID_BODY')
      expect((await submit('192.0.2.4', { company: '界'.repeat(2800) })).status).toBe(413)

      const bot = { company: ' robot ', sms_consent: true }
      for (let i = 0; i < 5; ++i) {
        const decoy = await submit('192.0.2.5', bot)
        expect(decoy.status).toBe(201)
        expect(decoy.data).toEqual({ ...yes.data, id: null })
      }
      const blocked = await submit('192.0.2.5', bot)
      expect(blocked.status).toBe(429)
      expect(blocked.data).toEqual({ code: 'RATE_LIMITED', message: SMS_CONSENT_ERRORS.RATE_LIMITED,
        retry_after_seconds: expect.any(Number) })
      expect(blocked.data.retry_after_seconds).toBeGreaterThan(590)
      expect(blocked.data.retry_after_seconds).toBeLessThanOrEqual(600)
      expect(blocked.headers['retry-after']).toBe(String(blocked.data.retry_after_seconds))
      expect(await rows()).toHaveLength(2)

      expect((await api.get(adminPath, options)).status).toBe(401)
      const staff = await scope.resolve(Modules.USER).createUsers({ email: 'reviewer@example.test' })
      const token = sign({ actor_id: staff.id, actor_type: 'user', auth_identity_id: randomUUID() },
        scope.resolve('configModule').projectConfig.http.jwtSecret!)
      const search = (query: string) => api.get(adminPath + query, {
        ...options, headers: { authorization: 'Bearer ' + token },
      })
      const results = await search('?limit=1&offset=1')
      expectPrivate(results)
      expect(results.status).toBe(200)
      expect(results.data).toMatchObject({ limit: 1, offset: 1, count: 2, submissions: [{ id: yes.data.id }] })
      for (const q of ['Guest@Example', '212555', '(212) 555']) {
        expect((await search('?q=' + encodeURIComponent(q))).data).toMatchObject({
          count: 1, submissions: [{ id: yes.data.id, consent_copy: copy }],
        })
      }
      expect((await search('?q=' + encodeURIComponent('email-only@example'))).data).toMatchObject({
        count: 1, submissions: [{ id: no.data.id, phone: null, phone_normalized: null }],
      })
      expect((await search('?q=%25')).data.count).toBe(0)
      expect((await search('?limit=101')).status).toBe(400)
      await db.query('UPDATE d4u_sms_consent_submission SET deleted_at=now() WHERE id=$1', [yes.data.id])
      expect((await search('')).data.count).toBe(1)
      // With production-style grants enabled, a signed-in but unassigned employee is denied.
      process.env.STAFF_ACCESS_ENABLED = 'true'
      try { expect((await search('')).status).toBe(403) }
      finally { process.env.STAFF_ACCESS_ENABLED = 'false' }

      await migrate('down')
      await migrate('down')
      expect((await db.query("SELECT to_regclass('d4u_sms_consent_submission') AS name")).rows[0].name).toBeNull()
      await migrate('up')
      expect(await rows()).toHaveLength(0)
    })
  },
})
