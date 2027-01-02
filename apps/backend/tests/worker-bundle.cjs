// Run in a clean directory containing only the release and its locked dependencies.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { existsSync, readdirSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const { spawnSync } = require('node:child_process')
const { registerHooks } = require('node:module')
const { pathToFileURL } = require('node:url')

const MIGRATIONS_DIR = 'dist/worker/migrations'

function bundledMigrations() {
  const names = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.sql$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort()
  return names.map((name) => {
    const match = /^(\d{14})_[a-z0-9_]+\.sql$/.exec(name)
    assert.ok(match, `Invalid bundled migration filename: ${name}`)
    const sql = readFileSync(join(MIGRATIONS_DIR, name), 'utf8').replace(/\r\n/g, '\n')
    const checksum_sha256 = createHash('sha256').update(sql).digest('hex')
    return { name, version: match[1], sql, checksum_sha256 }
  })
}

function isBaselineOnly(migrations) {
  return (
    migrations.length === 1 &&
    migrations[0].name === '00000000000000_baseline_marker.sql' &&
    migrations[0].sql.split('\n').every((line) => !line.trim() || line.trimStart().startsWith('--'))
  )
}

if (require.main === module) {
  assert(!existsSync('.medusa'))
  assert(!existsSync('node_modules/@medusajs'))
  assert(!existsSync('node_modules/ioredis'))
  assert(!existsSync('node_modules/fastify'))
  const migrations = bundledMigrations()
  assert.ok(migrations.length >= 1, 'Expected at least one bundled SQL migration')
  const baselineOnly = isBaselineOnly(migrations)
  const expectedPending = migrations.map((m) => m.version).join(', ')

  const scan = spawnSync(process.execPath, ['--require', __filename, 'dist/worker/index.js',
    'review-media-opt-backfill', '--dry-run'], {
    encoding: 'utf8', timeout: 15000, env: { DATABASE_URL: 'postgres://localhost:1/unused', PENDING: 'no' },
  })
  assert.equal(scan.status, 0, scan.stderr + scan.stdout)
  assert.deepEqual(JSON.parse(scan.stdout), {dryRun:true,total:0,videos:0,images:0,bytes:0,pending:[],failed:[]})

  for (const entry of ['index', 'migrate']) {
    const path = 'dist/worker/' + entry + '.js'
    assert.doesNotMatch(readFileSync(path, 'utf8'), /@medusajs\/|\.medusa\/server|\bioredis\b|\bfastify\b/)
    const cases = [
      { mode: 'yes', expectStatus: 1, match: new RegExp(`pending: ${expectedPending}`) },
      { mode: 'no', expectStatus: 0, match: entry === 'index' ? /"event":"started"/ : /"event":"migrated"/ },
      {
        mode: 'missing_42p01',
        expectStatus: baselineOnly ? 0 : 1,
        match: baselineOnly
          ? (entry === 'index' ? /"event":"started"/ : /"event":"migrated"/)
          : new RegExp(`Missing public\\.d4u_schema_migrations; pending: ${expectedPending}`),
      },
    ]
    for (const tc of cases) {
      const result = spawnSync(process.execPath, ['--require', __filename, path], {
        encoding: 'utf8', timeout: 15000,
        env: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgres://localhost:1/unused', PENDING: tc.mode,
          WEBSITE_WORKER_AUTO_MIGRATE: 'true', TRACKING_DELIVERY_ENGINE: 'graphile_worker',
          INVOICE_EMAIL_ENABLED: 'true', INVOICE_EMAIL_DELIVERY_ENGINE: 'graphile_worker',
          PAID_NOTIFICATIONS_ENABLED: 'true', PAID_NOTIFICATIONS_DELIVERY_ENGINE: 'graphile_worker',
          CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE: 'graphile_worker',
          ORDER_CENTER_EVENTS_DELIVERY_ENGINE: 'graphile_worker',
        },
      })
      assert.equal(result.status, tc.expectStatus, `${entry} (${tc.mode}): ${result.stderr}${result.stdout}`)
      assert.match(result.stdout, tc.match, `${entry} (${tc.mode}): ${result.stdout}`)
    }
  }
} else {
  // Use real pg and Graphile modules. Intercept all database work, including
  // the explicit migration entry point, so the smoke never needs a database.
  require('pg').Pool.prototype.query = async function (sql) {
    if (sql.includes('d4u_schema_migrations')) {
      if (process.env.PENDING === 'yes') return { rows: [] }
      if (process.env.PENDING === 'missing_42p01') {
        throw Object.assign(Error('no table'), { code: '42P01' })
      }
      return {
        rows: bundledMigrations().map(({ version, checksum_sha256 }) => ({ version, checksum_sha256 })),
      }
    }
    if (sql.startsWith('SELECT key,payload FROM d4u_content_record')) return { rows: [] }
    assert.match(sql, /d4u_comms_delivery_log/)
    return { rows: [{ installed: true }] }
  }
  const graphile = pathToFileURL(require.resolve('graphile-worker')).href
  registerHooks({
    resolve(name, context, next) {
      if (name !== 'graphile-worker') return next(name, context)
      const source = `
        export * from '${graphile}'
        export async function runMigrations() {}
        export async function run({taskList, preset}) {
          if (!preset.plugins?.some(p => p.name === 'WebsiteExplicitMigrations')) throw Error('Missing migration guard')
          for (const task of ['site.build_preview', 'review_media_optimize', 'comms.send_sms', 'tracking.deliver_outbox_event', 'invoice.send_email',
              'paid_notifications.deliver', 'custom_outbox.deliver_event', 'order_center.deliver_event']) {
            if (!taskList[task]) throw Error('Missing task ' + task)
          }
          return { promise: new Promise(resolve => setImmediate(() => {
            process.emit('SIGTERM')
            resolve()
          })), stop: async () => {} }
        }`
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) }
    },
  })
}
