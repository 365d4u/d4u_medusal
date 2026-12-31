import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { Modules } from '@medusajs/framework/utils'
import LegacyContentService, { legacyContentService } from '../src/modules/legacy-content/service'
import SmsConsentService, { smsConsentService } from '../src/modules/sms-consent/service'
import CustomizationService, { customizationService } from '../src/modules/customization/service'
import { customizationRuntime } from '../src/adapters/medusa-customization-acl'
import { discoverD4uMigrations, runD4uMigrations } from '../src/lib/d4u-migrations'
import { startProductionRuntimePreflight } from '../src/lib/runtime-preflight'
import { SMS_CONSENT_COPY_VERSION } from '../src/shared/contracts'

test('runD4uMigrations applies all 55 historical d4u_* migrations on an empty DB and is idempotent', async (t) => {
  const discovered = discoverD4uMigrations()
  assert.equal(discovered.length, 55)

  const pg = new PGlite()
  t.after(() => pg.close())

  const first = await runD4uMigrations(pg, { advisoryLock: false })
  assert.equal(first.total, 55)
  assert.equal(first.applied.length, 55)
  assert.equal(first.skipped.length, 0)

  const second = await runD4uMigrations(pg, { advisoryLock: false })
  assert.equal(second.total, 55)
  assert.equal(second.applied.length, 0)
  assert.equal(second.skipped.length, 55)

  const recorded = await pg.query<{ count: number }>('SELECT count(*)::int AS count FROM public.mikro_orm_migrations')
  assert.equal(recorded.rows[0].count, 55)

  const expectedTables = [
    'd4u_content_record',
    'd4u_sms_consent_submission',
    'd4u_custom_order',
    'd4u_custom_payment_card',
    'd4u_custom_product_spec',
    'd4u_payment_intent',
    'd4u_payment_target_ref',
    'd4u_storefront_checkout_attempt',
    'd4u_staff_iam_session',
    'd4u_staff_audit_log',
    'd4u_attribution_record',
    'd4u_tracking_outbox_event',
    'd4u_customer_profile',
    'd4u_order',
    'd4u_landing_draft',
    'd4u_category_page_draft',
    'd4u_story_placement',
    'd4u_high_custom_pin_placement',
  ]
  for (const table of expectedTables) {
    const { rows: [row] } = await pg.query<{ reg: string | null }>('SELECT to_regclass($1) AS reg', [`public.${table}`])
    assert.ok(row?.reg, `Expected table ${table} to exist after d4u migrations`)
  }
})

test('LegacyContentService pure pg DAO preserves CRUD, soft-delete, sorting, pagination and upsert semantics', async (t) => {
  const pg = new PGlite()
  t.after(() => pg.close())
  await runD4uMigrations(pg, { advisoryLock: false })

  const dao = new LegacyContentService(pg)
  const created = await dao.createContentRecords({ key: 'wishlist:cus_1', payload: { ids: ['p1'] } })
  assert.equal(created.key, 'wishlist:cus_1')
  assert.deepEqual(created.payload, { ids: ['p1'] })

  await dao.createContentRecords([
    { key: 'a_key', payload: { n: 1 } },
    { key: 'b_key', payload: { n: 2 } },
  ])

  const ordered = await dao.listContentRecords(
    { key: ['a_key', 'b_key'] },
    { order: { key: 'DESC' }, take: 1, skip: 0 },
  )
  assert.equal(ordered.length, 1)
  assert.equal(ordered[0].key, 'b_key')

  const updated = await dao.updateContentRecords({ id: created.id, payload: { ids: ['p1', 'p2'] } })
  assert.deepEqual(updated?.payload, { ids: ['p1', 'p2'] })

  const upserted1 = await dao.upsertContentRecord('global_policies', { v: 1 })
  const upserted2 = await dao.upsertContentRecord('global_policies', { v: 2 })
  assert.equal(upserted2.id, upserted1.id)
  assert.deepEqual(upserted2.payload, { v: 2 })

  assert.equal(await dao.softDeleteContentRecords({ key: 'global_policies' }), 1)
  assert.deepEqual(await dao.listContentRecords({ key: 'global_policies' }), [])

  // Re-inserting a key after soft-delete succeeds under the partial unique index
  const recreated = await dao.upsertContentRecord('global_policies', { v: 3 })
  assert.notEqual(recreated.id, upserted1.id)
  assert.deepEqual(recreated.payload, { v: 3 })

  // Unregistered scope falls back to pure-PG singleton
  const fallback = legacyContentService({ resolve: () => undefined })
  assert.ok(fallback instanceof LegacyContentService)
})

test('SmsConsentService pure pg DAO preserves record, escaping search, digits search, soft-delete and pagination', async (t) => {
  const pg = new PGlite()
  t.after(() => pg.close())
  await runD4uMigrations(pg, { advisoryLock: false })

  const dao = new SmsConsentService(pg)
  const id1 = await dao.record({
    first_name: 'Lina',
    last_name: 'Chen',
    phone: '+1 (212) 555-0142',
    phone_normalized: '+12125550142',
    email: 'guest@example.test',
    sms_consent: true,
    terms_accepted: true,
    source_url: '/sms-consent',
  }, '192.0.2.1', 'z'.repeat(600))
  assert.match(id1, /^smsconsent_/)

  const id2 = await dao.record({
    first_name: 'Ana',
    last_name: 'Lin',
    phone: null,
    phone_normalized: null,
    email: 'email-only@example.test',
    sms_consent: false,
    terms_accepted: true,
    source_url: '/sms-consent',
  }, 'unknown', undefined)

  const page = await dao.search('', 1, 0)
  assert.equal(page.count, 2)
  assert.equal(page.submissions.length, 1)
  assert.equal(page.submissions[0].consent_copy_version, SMS_CONSENT_COPY_VERSION)

  assert.equal((await dao.search('Guest@Example', 20, 0)).count, 1)
  assert.equal((await dao.search('212555', 20, 0)).count, 1)
  assert.equal((await dao.search('(212) 555', 20, 0)).count, 1)
  assert.equal((await dao.search('%', 20, 0)).count, 0)
  assert.equal((await dao.search('email-only@example', 20, 0)).submissions[0].id, id2)

  // Soft-deleted rows are excluded from search
  await pg.query('UPDATE d4u_sms_consent_submission SET deleted_at = now() WHERE id = $1', [id1])
  assert.equal((await dao.search('', 20, 0)).count, 1)

  const fallback = smsConsentService({ resolve: () => undefined })
  assert.ok(fallback instanceof SmsConsentService)
})

test('customizationRuntime lazily resolves Medusa native modules instead of eagerly at construction', () => {
  const resolved: string[] = []
  const scope = {
    resolve(key: string) {
      resolved.push(key)
      if (key === 'configModule') return { projectConfig: { http: { jwtSecret: 'secret' } } }
      return undefined
    },
  } as any

  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL = 'postgres://127.0.0.1/lazy-acl-fixture'
  try {
    const rt = customizationRuntime(scope)
    assert.ok(rt.reader)
    assert.equal(resolved.includes(Modules.ORDER), false)
    assert.equal(resolved.includes(Modules.PRODUCT), false)
    assert.equal(resolved.includes(Modules.CUSTOMER), false)
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previous
  }

  const fallback = customizationService({ resolve: () => undefined })
  assert.ok(fallback instanceof CustomizationService)
})

test('startProductionRuntimePreflight is a no-op outside production, fails fast on env issues, and calls onFailure on DB errors', async () => {
  assert.equal(startProductionRuntimePreflight({ NODE_ENV: 'development' }), undefined)
  assert.throws(() => startProductionRuntimePreflight({ NODE_ENV: 'production' }), /DATABASE_URL/)

  const origin = 'https://www.365d4u.com'
  const prodEnv: NodeJS.ProcessEnv = {
    NODE_ENV: 'production', BUSINESS_ENVIRONMENT: 'production', STAFF_ACCESS_ENABLED: 'true',
    DATABASE_URL: 'postgres://db.invalid', REDIS_URL: 'redis://redis.invalid', JWT_SECRET: 'j'.repeat(32),
    COOKIE_SECRET: 'c'.repeat(32), CUSTOMER_AUTH_OTP_SECRET: 'o'.repeat(32), CUSTOMER_AUTH_TRUSTED_PROXIES: '127.0.0.1,::1',
    STOREFRONT_URL: origin, PUBLIC_BACKEND_URL: origin, CUSTOM_STOREFRONT_URL: origin,
    ADMIN_CORS: origin, AUTH_CORS: origin, STORE_CORS: origin, R2_BUCKET: 'bucket',
    R2_ENDPOINT: 'https://' + 'b'.repeat(32) + '.r2.cloudflarestorage.com',
    R2_ACCESS_KEY_ID: 'fixture', R2_SECRET_ACCESS_KEY: 'private-r2-key',
    PAID_SMTP_HOST: 'smtp.invalid', PAID_SMTP_FROM: 'test@example.invalid',
    TRACKING_DELIVERY_ENGINE: 'graphile_worker',
    CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE: 'graphile_worker',
  }
  let captured: unknown
  await startProductionRuntimePreflight(prodEnv, {
    db: { query: async () => ({ rows: [{ healthy: false }] }) } as any,
    onFailure: (err) => { captured = err },
  })
  assert.ok(captured instanceof Error && captured.message === 'invoice-audit')
})

test('medusa-config retires all 12 custom modules while retaining native providers', () => {
  const prev = { ...process.env }
  Object.assign(process.env, {
    BUSINESS_ENVIRONMENT: 'production',
    STOREFRONT_URL: 'https://www.365d4u.com',
    PUBLIC_BACKEND_URL: 'https://www.365d4u.com',
    R2_ENDPOINT: 'https://00000000000000000000000000000000.r2.cloudflarestorage.com',
    R2_BUCKET: 'test-bucket',
    R2_ACCESS_KEY_ID: 'test-key',
    R2_SECRET_ACCESS_KEY: 'test-secret',
    R2_PUBLIC_URL: 'https://img.3654u.top',
  })
  try {
    const configPath = require.resolve('../medusa-config')
    delete require.cache[configPath]
    const cfg = require(configPath)
    const rawModules = Array.isArray(cfg.modules) ? cfg.modules : Object.values(cfg.modules ?? {})
    const resolves = rawModules.map((m: any) => m?.resolve).filter(Boolean)
    const retired = [
      './src/modules/staff-iam',
      './src/modules/legacy-content',
      './src/modules/sms-consent',
      './src/modules/customization',
      './src/modules/tracking',
      './src/modules/landing',
      './src/modules/category-page',
      './src/modules/stories',
      './src/modules/high-custom-pins',
      './src/modules/customer-account',
      './src/modules/storefront-checkout',
      './src/modules/unified-payment',
    ]
    for (const mod of retired) {
      assert.equal(resolves.includes(mod), false, `Retired module ${mod} must not be in medusa-config`)
    }
    assert.ok(resolves.includes('@medusajs/medusa/file'))
    assert.ok(resolves.includes('@medusajs/medusa/auth'))
    assert.ok(resolves.includes('@medusajs/medusa/payment'))
  } finally {
    process.env = prev
  }
})
