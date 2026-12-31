import { Pool } from 'pg'
import { getMigrationStatus, runMigrations } from './index.ts'

async function main(args: string[]) {
  let dir = ''
  let databaseUrl = process.env.DATABASE_URL
  let lockKey: string | undefined
  let status = false
  let dryRun = false
  let allowOutOfOrder = false
  while (args.length) {
    const flag = args.shift()
    const value = () => {
      const arg = args.shift()
      if (!arg || arg.startsWith('--')) throw new Error('Missing value for ' + flag)
      return arg
    }
    switch (flag) {
      case '--dir': dir = value(); break
      case '--database-url': databaseUrl = value(); break
      case '--lock-key': lockKey = value(); break
      case '--status': status = true; break
      case '--dry-run': dryRun = true; break
      case '--allow-out-of-order': allowOutOfOrder = true; break
      default: throw new Error('Unknown argument: ' + flag)
    }
  }
  if (!dir || !databaseUrl) throw new Error('Require --dir and --database-url or DATABASE_URL')
  const pool = new Pool({ connectionString: databaseUrl })
  try {
    const options = { dir, lockKey, dryRun, allowOutOfOrder }
    if (status) console.log(JSON.stringify(await getMigrationStatus(pool, options)))
    else console.log(JSON.stringify({ [dryRun ? 'pending' : 'applied']: await runMigrations(pool, options) }))
  } finally {
    await pool.end()
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
