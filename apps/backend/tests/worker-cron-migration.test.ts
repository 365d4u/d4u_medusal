import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { Pool } from 'pg'
import {
  CUSTOMER_AUTH_MAINTENANCE_CRON_TASK,
  CUSTOM_OUTBOX_REPAIR_CRON_TASK,
  DAILY_SHIPMENTS_CRON_TASK,
  GUEST_DEPOSIT_EXPIRY_CRON_TASK,
  INVOICE_EMAIL_RECONCILE_CRON_TASK,
  ORDER_CENTER_RECONCILE_CRON_TASK,
  PAID_NOTIFICATIONS_RECONCILE_CRON_TASK,
  RECONCILE_PAID_ORDERS_CRON_TASK,
  STAFF_DIRECTORY_CRON_TASK,
  TRACKING_REPAIR_CRON_TASK,
  WORKER_CRON_TASKS,
  createWorkerCronLogger,
  sanitizeCronWarning,
  websiteCron,
  withCronLock,
  workerCronItems,
  workerCronTasks,
} from '../src/worker/cron'
import { websiteTasks } from '../src/worker/registry'
import { workerOptions, workerRuntimeIssues } from '../src/worker/runtime'
import { PRIORITY_LOW } from '../src/worker/priorities'
import { startSync } from '../src/lib/daily-sync/service'
import { runCustomerAuthMaintenance } from '../src/modules/customer-account/maintenance'
import { expireGuestDeposits } from '../src/modules/customization/guest-deposit-expiry'
import { initializeCustomizationSchema } from '../src/modules/customization/schema-v1'
import { issueOtp } from '../src/modules/customer-account/otp'
import { accountDatabase } from '../src/modules/customer-account/database'
import { reconcilePaidOrders } from '../src/modules/customer-account/reconcile-paid-orders'

const srcRoot = resolve(__dirname, '../src')

function resolveTsFile(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null
  const base = resolve(dirname(fromFile), specifier)
  for (const candidate of [base + '.ts', join(base, 'index.ts'), base + '.js', join(base, 'index.js')]) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function staticRuntimeImports(source: string): string[] {
  const cleaned = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  const specs: string[] = []
  const importRe = /^\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm
  for (const match of cleaned.matchAll(importRe)) {
    const line = match[0]
    if (/^\s*import\s+type\b/.test(line) || /^\s*export\s+type\b/.test(line)) continue
    specs.push(match[1])
  }
  return specs
}

function workerLazyRequires(source: string): string[] {
  const specs: string[] = []
  const reqRe = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const match of source.matchAll(reqRe)) {
    specs.push(match[1])
  }
  return specs
}

test('src/jobs retains ONLY the 6 Medusa-workflow-dependent jobs and deletes all 10 migrated jobs', () => {
  const files = readdirSync(join(srcRoot, 'jobs'))
    .filter((f) => f.endsWith('.ts'))
    .sort()
  assert.deepEqual(files, [
    'custom-order-payment-recovery.ts',
    'invoice-installment-recovery.ts',
    'storefront-checkout-expiry.ts',
    'storefront-checkout-recovery.ts',
    'unified-payment-expiry.ts',
    'unified-payment-recovery.ts',
  ])
})

test('worker 69 static import graph (including lazy-required cron/task modules) has zero @medusajs/* and zero ioredis imports', () => {
  const entryFiles = [
    join(srcRoot, 'worker/index.ts'),
    join(srcRoot, 'worker/registry.ts'),
    join(srcRoot, 'worker/cron.ts'),
    join(srcRoot, 'worker/runtime.ts'),
    join(srcRoot, 'worker/enqueue.ts'),
    join(srcRoot, 'worker/migrate.ts'),
  ]
  const visited = new Set<string>()
  const queue = [...entryFiles]
  const violations: string[] = []

  while (queue.length) {
    const file = queue.pop()!
    if (visited.has(file)) continue
    visited.add(file)
    const content = readFileSync(file, 'utf8')
    const specs = [
      ...staticRuntimeImports(content),
      ...(file.startsWith(join(srcRoot, 'worker/')) ? workerLazyRequires(content) : []),
    ]
    for (const spec of specs) {
      if (spec.startsWith('@medusajs/') || spec === 'ioredis' || spec.startsWith('ioredis/')) {
        violations.push(`${file.replace(srcRoot + '/', '')} -> ${spec}`)
        continue
      }
      const next = resolveTsFile(file, spec)
      if (next && !visited.has(next)) queue.push(next)
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Worker 69 must not statically import @medusajs/* or ioredis:\n${violations.join('\n')}`,
  )
  assert.ok(visited.size >= 30, `Expected full transitive scan (>=30 files), got ${visited.size}`)
})

test('workerCronItems and websiteTasks enforce env gating, PRIORITY_LOW, dedicated queues, jobKeys, and Graphile parsing', async (t) => {
  const prev = process.env
  t.after(() => {
    process.env = prev
  })
  const db = {} as Pool

  process.env = {}
  assert.deepEqual(
    workerCronItems().map((c) => c.task).sort(),
    [CUSTOMER_AUTH_MAINTENANCE_CRON_TASK, GUEST_DEPOSIT_EXPIRY_CRON_TASK].sort(),
  )
  assert.deepEqual(
    Object.keys(workerCronTasks(db)).sort(),
    [CUSTOMER_AUTH_MAINTENANCE_CRON_TASK, GUEST_DEPOSIT_EXPIRY_CRON_TASK].sort(),
  )

  process.env = { WEBSITE_WORKER_CRON_DISABLED: 'true' }
  assert.deepEqual(workerCronItems(), [])
  assert.deepEqual(workerCronTasks(db), {})

  process.env = {
    TRACKING_DELIVERY_ENGINE: 'graphile_worker',
    CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE: 'graphile_worker',
    ORDER_CENTER_EVENTS_DELIVERY_ENGINE: 'graphile_worker',
    INVOICE_EMAIL_DELIVERY_ENGINE: 'graphile_worker',
    INVOICE_EMAIL_ENABLED: 'true',
    PAID_NOTIFICATIONS_DELIVERY_ENGINE: 'graphile_worker',
    PAID_NOTIFICATIONS_ENABLED: 'true',
    STAFF_IAM_ENABLED: 'true',
    DAILY_FEISHU_ENABLED: 'true',
    PAID_ORDER_PROJECTION_ENABLED: 'true',
    PDS_AUTO_SYNC_ENABLED: 'true',
    WORKER_CUSTOM_PAYMENT_RECOVERY_ENABLED: 'true',
    WORKER_UNIFIED_NON_CART_SWEEP_ENABLED: 'true',
  }

  const cronItems = workerCronItems()
  assert.deepEqual(
    cronItems.map((c) => c.task).sort(),
    [...WORKER_CRON_TASKS].sort(),
  )

  const allTasks = websiteTasks(db)
  for (const taskName of WORKER_CRON_TASKS) {
    assert.equal(typeof allTasks[taskName], 'function', `Expected task ${taskName} to be registered`)
  }

  const schedules = Object.fromEntries(cronItems.map((c) => [c.task, c.match]))
  assert.equal(schedules[TRACKING_REPAIR_CRON_TASK], '* * * * *')
  assert.equal(schedules[CUSTOM_OUTBOX_REPAIR_CRON_TASK], '* * * * *')
  assert.equal(schedules[ORDER_CENTER_RECONCILE_CRON_TASK], '* * * * *')
  assert.equal(schedules[INVOICE_EMAIL_RECONCILE_CRON_TASK], '* * * * *')
  assert.equal(schedules[PAID_NOTIFICATIONS_RECONCILE_CRON_TASK], '* * * * *')
  assert.equal(schedules[STAFF_DIRECTORY_CRON_TASK], '* * * * *')
  assert.equal(schedules[DAILY_SHIPMENTS_CRON_TASK], '*/10 * * * *')
  assert.equal(schedules[GUEST_DEPOSIT_EXPIRY_CRON_TASK], '13 * * * *')
  assert.equal(schedules[CUSTOMER_AUTH_MAINTENANCE_CRON_TASK], '* * * * *')
  assert.equal(schedules[RECONCILE_PAID_ORDERS_CRON_TASK], '* * * * *')

  const queues = new Set<string>()
  const keys = new Set<string>()
  for (const item of cronItems) {
    assert.equal(item.options?.priority, PRIORITY_LOW)
    assert.equal(item.options?.jobKeyMode, 'preserve_run_at')
    assert.equal(item.options?.maxAttempts, 1)
    assert.ok(item.options?.queueName && !queues.has(item.options.queueName))
    assert.ok(item.options?.jobKey && !keys.has(item.options.jobKey))
    queues.add(item.options.queueName!)
    keys.add(item.options.jobKey!)
  }

  const { parseCronItems } = await import('graphile-worker')
  const parsed = parseCronItems(websiteCron())
  assert.equal(parsed.length, WORKER_CRON_TASKS.length + 1)
  assert.ok(parsed.some((p) => p.task === 'pds.scan_recent'))
})

test('withCronLock prevents overlapping runs and always unlocks/releases on success or failure', async () => {
  const events: string[] = []
  let lockAvailable = true
  const mockPool = {
    async connect() {
      events.push('connect')
      return {
        async query(sql: string) {
          if (sql.includes('pg_try_advisory_lock')) {
            events.push('try_lock:' + lockAvailable)
            return { rows: [{ ok: lockAvailable }] }
          }
          if (sql.includes('pg_advisory_unlock')) {
            events.push('unlock')
            return { rows: [{ pg_advisory_unlock: true }] }
          }
          throw new Error('Unexpected SQL: ' + sql)
        },
        release(discard?: boolean) {
          events.push('release:' + Boolean(discard))
        },
      }
    },
  } as unknown as Pool

  let ran = 0
  assert.equal(
    await withCronLock(mockPool, 'sample', async () => {
      ran++
    }),
    true,
  )
  assert.equal(ran, 1)
  assert.deepEqual(events, ['connect', 'try_lock:true', 'unlock', 'release:false'])

  events.length = 0
  lockAvailable = false
  assert.equal(
    await withCronLock(mockPool, 'sample', async () => {
      ran++
    }),
    false,
  )
  assert.equal(ran, 1)
  assert.deepEqual(events, ['connect', 'try_lock:false', 'release:false'])

  events.length = 0
  lockAvailable = true
  await assert.rejects(
    withCronLock(mockPool, 'sample', async () => {
      throw new Error('boom')
    }),
    /boom/,
  )
  assert.deepEqual(events, ['connect', 'try_lock:true', 'unlock', 'release:false'])
})

test('daily_shipments.sync silently skips without error when DAILY_FEISHU_ENABLED is unset on worker 69', async (t) => {
  const prev = process.env
  t.after(() => {
    process.env = prev
  })
  process.env = { BUSINESS_ENVIRONMENT: 'production' }
  assert.equal(await startSync('scheduled'), 'disabled')
  process.env = {
    BUSINESS_ENVIRONMENT: 'production',
    DAILY_FEISHU_ENABLED: 'true',
    DAILY_FEISHU_APP_ID: 'app',
    DAILY_FEISHU_APP_SECRET: 'secret',
    DAILY_FEISHU_READY_FILE: '/nonexistent/path/ready-file',
  }
  assert.equal(await startSync('scheduled'), 'disabled')
})

test('always-on cron tasks safely no-op on minimal databases lacking optional tables', async (t) => {
  const prev = process.env
  t.after(() => {
    process.env = prev
  })
  process.env = {}
  const db = {
    async query(sql: string) {
      assert.match(sql, /to_regclass/)
      return { rows: [{ installed: false }] }
    },
  } as unknown as Pool
  const tasks = workerCronTasks(db)
  await tasks[GUEST_DEPOSIT_EXPIRY_CRON_TASK]!({}, {} as never)
  await tasks[CUSTOMER_AUTH_MAINTENANCE_CRON_TASK]!({}, {} as never)
})

test('pure-PG runCustomerAuthMaintenance purges expired records and drains password_reset mail without Medusa', async (t) => {
  const pg = new PGlite()
  t.after(() => pg.close())
  await pg.exec(`
    CREATE TABLE customer(id text PRIMARY KEY, email text, deleted_at timestamptz);
    CREATE TABLE d4u_customer_google_challenge(token_hash text PRIMARY KEY, expires_at timestamptz NOT NULL);
    CREATE TABLE d4u_customer_auth_otp(
      id text PRIMARY KEY, email_normalized text NOT NULL, purpose text NOT NULL, code_hash text NOT NULL,
      attempts int NOT NULL DEFAULT 0, max_attempts int NOT NULL DEFAULT 5, request_ip_hash text,
      expires_at timestamptz NOT NULL, consumed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE d4u_customer_auth_mail_outbox(
      id text PRIMARY KEY, email_normalized text NOT NULL, purpose text NOT NULL, payload_ciphertext text,
      status text NOT NULL, attempts int NOT NULL DEFAULT 0, max_attempts int NOT NULL DEFAULT 3,
      next_retry_at timestamptz NOT NULL DEFAULT now(), last_error_code text, sent_at timestamptz,
      expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE d4u_customer_refresh_session(
      id text PRIMARY KEY, customer_id text NOT NULL, family_id text NOT NULL, token_hash text NOT NULL,
      expires_at timestamptz NOT NULL, revoked_at timestamptz, rotated_at timestamptz,
      rotation_grace_until timestamptz, rotation_receipt_ciphertext text, deleted_at timestamptz
    );
    INSERT INTO customer(id, email) VALUES ('cus_1', 'buyer@example.test');
    INSERT INTO d4u_customer_google_challenge(token_hash, expires_at) VALUES ('old_hash', now() - interval '1 hour');
    INSERT INTO d4u_customer_refresh_session(id, customer_id, family_id, token_hash, expires_at, rotation_grace_until, rotation_receipt_ciphertext)
      VALUES ('sess_live', 'cus_1', 'fam_1', 'tok_1', now() + interval '1 day', now() - interval '1 minute', 'sealed'),
             ('sess_old', 'cus_1', 'fam_2', 'tok_2', now() - interval '1 day', NULL, NULL);
  `)
  const db = accountDatabase({
    connect: async () => ({
      query: (sql: string, params?: unknown[]) => pg.query(sql, params),
      release() {},
    }),
  } as unknown as Pool)
  const secret = 'worker-cron-test-secret'
  await db.run((work) => work.transaction((tx) => issueOtp(tx, secret, 'buyer@example.test', 'password_reset', '127.0.0.1')))
  const sent: string[] = []
  const result = await runCustomerAuthMaintenance(undefined, {
    db,
    secret,
    resumeTimers: false,
    mailer: () => async (email, purpose, code) => {
      sent.push(`${email}:${purpose}:${code.length}`)
    },
  })
  assert.equal(result.purged.sessions, 1)
  assert.equal(result.purged.receipts, 1)
  assert.equal(result.drained, 1)
  assert.equal(sent.length, 1)
  assert.match(sent[0], /^buyer@example\.test:password_reset:6$/)
  const { rows: [live] } = await pg.query<{ rotation_receipt_ciphertext: string | null }>(
    `SELECT rotation_receipt_ciphertext FROM d4u_customer_refresh_session WHERE id='sess_live'`,
  )
  assert.equal(live.rotation_receipt_ciphertext, null)
})

test('pure-PG expireGuestDeposits runs cleanly via worker transaction runtime without Medusa ACL', async (t) => {
  const pg = new PGlite()
  t.after(() => pg.close())
  await initializeCustomizationSchema(pg)
  await pg.exec(`
    CREATE TABLE d4u_payment_gateway_evidence(
      business_env text, session_id text, target_type text, target_ref text,
      allocation_status text, psp_transaction_id text
    );
    INSERT INTO d4u_custom_payment_card(
      id, card_no, access_token, customer_id, customer_email, currency_code, total_amount_cents,
      raw_total_amount_cents, items_json, status, source, created_by_staff_id, expires_at, ocean_over_limit
    ) VALUES (
      'cc_gd_expired', 'CARD-GD-1', 'tok_gd_1', 'cc_gd_expired', 'guest@example.test', 'usd', 5000,
      '{"value":"5000","precision":20}', '[{"custom_order_id":"co_gd_1","item_kind":"new_draft_deposit"}]',
      'open', 'storefront_self_serve', 'system', now() - interval '1 hour', false
    );
    INSERT INTO d4u_custom_order(
      id, order_no, customer_id, customer_email, title, product_id, variant_id, sku, product_classification,
      product_total_cents, paid_total_cents, threshold_policy_code, threshold_policy_snapshot_json,
      spec_json, staff_id, status, source
    ) VALUES (
      'co_gd_1', 'CO-GD-1', 'cc_gd_expired', 'guest@example.test', 'Ring', 'p1', 'v1', 'SKU1', 'ring',
      50000, 0, 'policy', '{}', '{"origin":"guest_self_serve","guest_card_id":"cc_gd_expired"}',
      'system', 'draft', 'storefront_self_serve'
    );
  `)
  const expired = await expireGuestDeposits({
    transaction: (work) =>
      pg.transaction((tx) => work({ query: (sql: string, params?: unknown[]) => tx.query(sql, params) } as any)),
  })
  assert.equal(expired, 1)
  const { rows: [card] } = await pg.query<{ status: string }>(
    `SELECT status FROM d4u_custom_payment_card WHERE id='cc_gd_expired'`,
  )
  const { rows: [order] } = await pg.query<{ status: string }>(
    `SELECT status FROM d4u_custom_order WHERE id='co_gd_1'`,
  )
  assert.equal(card.status, 'expired')
  assert.equal(order.status, 'cancelled')
})

test('workerCronLogger suppresses expected-disabled order-center warnings and emits sanitized messages for real warnings', (t) => {
  const lines: string[] = []
  t.mock.method(console, 'log', (line: string) => {
    lines.push(line)
  })

  // Unset ORDER_CENTER_EVENTS_START_AT: all 3 expected-disabled warnings are silenced.
  const disabledLogger = createWorkerCronLogger({ BUSINESS_ENVIRONMENT: 'production' })
  disabledLogger.warn('Order event backfill disabled: ORDER_CENTER_EVENTS_START_AT missing')
  disabledLogger.warn('Order event webhook disabled or invalid for production')
  disabledLogger.warn('Order event amqp disabled or invalid for production')
  assert.deepEqual(lines, [])

  // Configured ORDER_CENTER_EVENTS_START_AT + unconfigured amqp stays silent, while partial webhook warns.
  const partialLogger = createWorkerCronLogger({
    BUSINESS_ENVIRONMENT: 'production',
    ORDER_CENTER_EVENTS_START_AT: '2026-12-01T00:00:00Z',
    ORDER_CENTER_WEBHOOK_URL: 'https://hooks.example.test/secret',
  })
  partialLogger.warn('Order event amqp disabled or invalid for production')
  assert.deepEqual(lines, [])
  partialLogger.warn('Order event webhook disabled or invalid for production')
  assert.equal(lines.length, 1)
  assert.deepEqual(JSON.parse(lines[0]), {
    service: 'd4u-medusa-worker',
    event: 'cron_warning',
    level: 'warning',
    message: 'Order event webhook disabled or invalid for production',
  })

  // Legitimate warnings include sanitized message with URLs, emails, and newlines redacted.
  lines.length = 0
  disabledLogger.warn('paid-notifications failed for buyer@example.com via https://secret.example.test/hook?tok=1\nnext')
  assert.equal(lines.length, 1)
  const parsed = JSON.parse(lines[0])
  assert.equal(parsed.event, 'cron_warning')
  assert.equal(parsed.level, 'warning')
  assert.doesNotMatch(parsed.message, /buyer@example\.com|secret\.example\.test|\n/)
  assert.match(parsed.message, /\[redacted-email\]/)
  assert.match(parsed.message, /\[redacted-url\]/)
  assert.equal(sanitizeCronWarning('a\rb\nc\td'), 'a b c d')
})

test('reconcilePaidOrders forwards injected pool to projectPaidOrder without creating a secondary payment-shared pool', async (t) => {
  const prev = process.env
  t.after(() => {
    process.env = prev
  })
  process.env = { BUSINESS_ENVIRONMENT: 'test', DATABASE_URL: 'postgres://127.0.0.1:1/unused-secondary-pool' }
  const poolConnectSpy = t.mock.method(Pool.prototype, 'connect', async () => {
    throw new Error('Must not connect secondary payment-shared pg.Pool when db pool is injected')
  })

  const queries: string[] = []
  const client = {
    async query(sql: string) {
      queries.push(sql)
      return { rows: [], command: sql.trim().split(/\s+/)[0] }
    },
    release() {},
  }
  let pageCount = 0
  const injectedPool = {
    async query(sql: string) {
      queries.push(sql)
      if (pageCount++ === 0) {
        return { rows: [{ kind: 'intent', id: 'pi_1', stamp: '2026-12-31T00:00:00Z', late: false }] }
      }
      return { rows: [] }
    },
    async connect() {
      return client
    },
  } as unknown as Pool

  const summary = await reconcilePaidOrders(false, undefined, injectedPool)
  assert.deepEqual(summary, { scanned: 1, review: 0 })
  assert.equal(poolConnectSpy.mock.callCount(), 0)
  assert.ok(queries.some((sql) => sql.includes('BEGIN')))
  assert.ok(queries.some((sql) => sql.includes('COMMIT')))
})

test('workerOptions enforces production delivery engines before opening a database pool', async (t) => {
  const prev = process.env
  t.after(() => {
    process.env = prev
  })

  assert.deepEqual(
    workerRuntimeIssues({
      NODE_ENV: 'production',
      TRACKING_DELIVERY_ENGINE: 'graphile_worker',
      CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE: 'graphile_worker',
    }),
    [],
  )
  assert.deepEqual(
    workerRuntimeIssues({
      NODE_ENV: 'production',
      INVOICE_EMAIL_ENABLED: 'true',
      INVOICE_EMAIL_DELIVERY_ENGINE: 'legacy',
      PAID_NOTIFICATIONS_ENABLED: 'true',
      TRACKING_DELIVERY_ENGINE: 'legacy',
      CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE: 'legacy',
      ORDER_CENTER_EVENTS_DELIVERY_ENGINE: 'legacy',
    }),
    [
      'INVOICE_EMAIL_DELIVERY_ENGINE',
      'PAID_NOTIFICATIONS_DELIVERY_ENGINE',
      'TRACKING_DELIVERY_ENGINE',
      'CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE',
      'ORDER_CENTER_EVENTS_DELIVERY_ENGINE',
    ],
  )

  process.env = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://127.0.0.1:1/unused',
    TRACKING_DELIVERY_ENGINE: 'legacy',
    CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE: 'graphile_worker',
  }
  const logged: string[] = []
  t.mock.method(console, 'log', (line: string) => logged.push(line))
  await assert.rejects(workerOptions(), /Invalid delivery engine configuration: TRACKING_DELIVERY_ENGINE/)
  assert.ok(logged.some((line) => line.includes('"event":"invalid_delivery_engine"')))
})

test('worker cron passes resumeTimers: false to runCustomerAuthMaintenance and worker index cleans up auxiliary pools', () => {
  const cronSource = readFileSync(join(srcRoot, 'worker/cron.ts'), 'utf8')
  assert.match(cronSource, /runCustomerAuthMaintenance\(db,\s*\{[^}]*resumeTimers:\s*false[^}]*\}\)/)

  const indexSource = readFileSync(join(srcRoot, 'worker/index.ts'), 'utf8')
  assert.match(indexSource, /closePaymentPools\(\)/)
  assert.match(indexSource, /closeAccountEmailTransporter\(\)/)
  assert.match(indexSource, /triggerGracefulShutdown\(/)
})
