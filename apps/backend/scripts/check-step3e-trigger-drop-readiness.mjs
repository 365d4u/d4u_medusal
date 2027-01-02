#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const backendRoot = resolve(__dirname, '..')
const require = createRequire(import.meta.url)

function parseArgs(argv) {
  let databaseUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL || ''
  let lookbackHours = 48
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--database-url' && argv[i + 1]) {
      databaseUrl = argv[++i]
    } else if (arg.startsWith('--database-url=')) {
      databaseUrl = arg.slice('--database-url='.length)
    } else if (arg === '--lookback-hours' && argv[i + 1]) {
      const raw = argv[++i]
      if (!/^[1-9]\d*$/.test(raw)) throw new RangeError('--lookback-hours must be a positive integer >= 1.')
      lookbackHours = Number(raw)
    } else if (arg.startsWith('--lookback-hours=')) {
      const raw = arg.slice('--lookback-hours='.length)
      if (!/^[1-9]\d*$/.test(raw)) throw new RangeError('--lookback-hours must be a positive integer >= 1.')
      lookbackHours = Number(raw)
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/check-step3e-trigger-drop-readiness.mjs [--database-url <url>] [--lookback-hours <hours>]',
      )
      process.exit(0)
    }
  }
  return { databaseUrl, lookbackHours }
}

function loadChecker() {
  const compiledPath = resolve(backendRoot, '.medusa/server/src/lib/trigger-drop-readiness.js')
  if (existsSync(compiledPath)) {
    return require(compiledPath)
  }
  require(resolve(backendRoot, 'node_modules/ts-node/register'))
  return require(resolve(backendRoot, 'src/lib/trigger-drop-readiness.ts'))
}

async function main() {
  const { databaseUrl, lookbackHours } = parseArgs(process.argv.slice(2))
  if (!databaseUrl) {
    console.error('DATABASE_URL (or --database-url) is required.')
    process.exit(1)
  }

  const { Client } = require('pg')
  const { checkTriggerDropReadiness } = loadChecker()
  const client = new Client({ connectionString: databaseUrl, statement_timeout: 15_000 })
  await client.connect()
  try {
    await client.query('BEGIN TRANSACTION READ ONLY')
    const report = await checkTriggerDropReadiness(client, { lookbackHours })
    await client.query('COMMIT')
    console.log(JSON.stringify(report, null, 2))
    if (!report.ready) process.exitCode = 2
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    await client.end().catch(() => {})
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
