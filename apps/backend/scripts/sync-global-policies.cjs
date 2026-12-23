// Dedicated Woo archive replay. No Medusa bootstrap, migrations or catalog writes.
// See docs/woo-global-policies.md for provenance and production verification.
const { createHash, randomUUID } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const sha256 = 'af0b770733c2e45e0c8b803d6cb4c6894c3f681a4496b6a555835c99236b0b67'

async function sync(args, env, Client) {
  const dryRun = !args.length || (args.length === 1 && args[0] === '--dry-run')
  if (!dryRun && (args.length !== 2 || !args.includes('--apply') || !args.includes('--allow-production'))) {
    throw Error('Expected --dry-run or --apply --allow-production')
  }
  const bytes = readFileSync(join(__dirname, 'woo-global-policies.json'))
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw Error('Unexpected Woo snapshot')
  const payload = JSON.parse(bytes)
  const summary = { sha256, fields: Object.keys(payload).length, faqs: payload.faqs.items.length }
  if (dryRun) return { ...summary, result: 'offline dry-run' }
  if (env.BUSINESS_ENVIRONMENT !== 'production' || !env.DATABASE_URL?.trim()) {
    throw Error('Requires production BUSINESS_ENVIRONMENT and DATABASE_URL')
  }

  const db = new Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 5000, statement_timeout: 10000 })
  await db.connect()
  try {
    // Match the active-row partial unique index. A replay preserves id and updated_at.
    const { rowCount } = await db.query(`
      INSERT INTO d4u_content_record (id, key, payload)
      VALUES ($1, 'global_policies', $2::jsonb)
      ON CONFLICT (key) WHERE deleted_at IS NULL
      DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()
      WHERE d4u_content_record.payload IS DISTINCT FROM EXCLUDED.payload
    `, [randomUUID(), JSON.stringify(payload)])
    return { ...summary, result: rowCount ? 'written' : 'unchanged' }
  } finally {
    await db.end()
  }
}

module.exports = { sync }
if (require.main === module) {
  sync(process.argv.slice(2), process.env, require('pg').Client)
    .then(console.log)
    .catch(error => {
      console.error('Global policy sync failed:', error.code || error.message)
      process.exitCode = 1
    })
}
