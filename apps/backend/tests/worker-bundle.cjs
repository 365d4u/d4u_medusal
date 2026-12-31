// Run in a clean directory containing only the release and its locked dependencies.
const assert = require('node:assert/strict')
const { existsSync, readFileSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const { registerHooks } = require('node:module')
const { pathToFileURL } = require('node:url')

if (require.main === module) {
  assert(!existsSync('.medusa'))
  assert(!existsSync('node_modules/@medusajs'))
  for (const entry of ['index', 'migrate']) {
    const path = 'dist/worker/' + entry + '.js'
    assert.doesNotMatch(readFileSync(path, 'utf8'), /@medusajs\/|\.medusa\/server/)
    for (const pending of ['yes', 'no']) {
      const result = spawnSync(process.execPath, ['--require', __filename, path], {
        encoding: 'utf8', timeout: 15000,
        env: {
          DATABASE_URL: 'postgres://localhost:1/unused', PENDING: pending,
          WEBSITE_WORKER_AUTO_MIGRATE: 'true', TRACKING_DELIVERY_ENGINE: 'graphile_worker',
          INVOICE_EMAIL_ENABLED: 'true', INVOICE_EMAIL_DELIVERY_ENGINE: 'graphile_worker',
          PAID_NOTIFICATIONS_ENABLED: 'true', PAID_NOTIFICATIONS_DELIVERY_ENGINE: 'graphile_worker',
          CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE: 'graphile_worker',
          ORDER_CENTER_EVENTS_DELIVERY_ENGINE: 'graphile_worker',
        },
      })
      assert.equal(result.status, pending === 'yes' ? 1 : 0, result.stderr + result.stdout)
      if (pending === 'yes') assert.match(result.stdout, /pending: 00000000000000/)
      else assert.match(result.stdout, entry === 'index' ? /"event":"started"/ : /"event":"migrated"/)
    }
  }
} else {
  // Use real pg and Graphile modules. Intercept all database work, including
  // the explicit migration entry point, so the smoke never needs a database.
  require('pg').Pool.prototype.query = async function (sql) {
    if (sql.includes('d4u_schema_migrations')) {
      if (process.env.PENDING === 'yes') return { rows: [] }
      throw Object.assign(Error('no table'), { code: '42P01' })
    }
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
          for (const task of ['comms.send_sms', 'tracking.deliver_outbox_event', 'invoice.send_email',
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
