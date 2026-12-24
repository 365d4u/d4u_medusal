const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { Client } = require('pg')

async function migrate() {
  const connectionString = process.env.SHORTLINK_DATABASE_URL || process.env.DATABASE_URL
  if (!connectionString) throw new Error('Missing database URL')
  const db = new Client({ connectionString, connectionTimeoutMillis: 5000 })
  await db.connect()
  try {
    await db.query(readFileSync(join(__dirname, '../sql/001_init.sql'), 'utf8'))
  } finally {
    await db.end()
  }
}

migrate().catch(error => {
  console.error('Shortlink migration failed', error.code || 'check database configuration')
  process.exitCode = 1
})
