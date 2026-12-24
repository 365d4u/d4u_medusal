const { readFileSync, existsSync } = require('node:fs')
const { join } = require('node:path')
const { Client } = require('pg')

async function migrate() {
  const migration = 'migrations/Migration20261224052401'
  const source = join(__dirname, '../src', migration + '.ts')
  const { Migration20261224052401 } = require(existsSync(source) ? source : join(__dirname, '../dist', migration))
  const connectionString = process.env.SHORTLINK_DATABASE_URL || process.env.DATABASE_URL
  if (!connectionString) throw new Error('Missing database URL')
  const db = new Client({ connectionString, connectionTimeoutMillis: 5000 })
  await db.connect()
  try {
    await db.query(readFileSync(join(__dirname, '../sql/001_init.sql'), 'utf8'))
    await new Migration20261224052401().up(db)
  } finally {
    await db.end()
  }
}

migrate().catch(error => {
  console.error('Shortlink migration failed', error.code || 'check database configuration')
  process.exitCode = 1
})
