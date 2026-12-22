// From apps/backend, with DATABASE_URL set for the target Medusa database:
// node .medusa/server/src/scripts/import-flow-order-staging.js --input <snapshot> --dry-run --summary-out <new-file>
// Use the complete export, not a page. Only --apply commits, in independent batches of 500.
// Counts describe the input after excluding tests. Protected/stale rows retain their stored values.
// No Medusa runtime, jobs or routes are started by this command.
import { createReadStream } from 'node:fs'
import { open, unlink } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { Client } from 'pg'
import { importFlowStaging } from '../modules/customer-account/flow-order-staging-import'
import type { FlowProduct } from '../modules/customer-account/flow-order-staging-projection'

async function* products(path: string): AsyncGenerator<FlowProduct> {
  const input = createReadStream(path, { encoding:'utf8' })
  const lines = createInterface({ input, crlfDelay:Infinity })
  try {
    for await (const line of lines) {
      if (line.trim()) yield JSON.parse(line)
    }
  } finally {
    lines.close()
    input.destroy()
  }
}

export async function importFile(args: string[]) {
  const { values } = parseArgs({args, options:{
    input:{type:'string'}, apply:{type:'boolean'}, 'dry-run':{type:'boolean'}, 'summary-out':{type:'string'},
  }})
  const path = values.input
  const output = values['summary-out']
  if (!path || !process.env.DATABASE_URL || (values.apply && values['dry-run'])) throw new Error('Invalid import options')
  const db = new Client({connectionString:process.env.DATABASE_URL})
  // Reserve the output before applying. Never overwrite the input or an earlier audit.
  const report = output ? await open(output,'wx',0o600) : null
  try {
    await db.connect()
    const summary = await importFlowStaging(db,products(path),values.apply === true)
    if (report) await report.writeFile(JSON.stringify(summary,null,2) + '\n')
    return summary
  } catch (error) {
    if (report && output) await unlink(output).catch(() => {})
    throw error
  } finally {
    await report?.close()
    await db.end()
  }
}

if (require.main === module) {
  importFile(process.argv.slice(2))
    .then(summary => console.log(JSON.stringify(summary,null,2)))
    .catch(() => {
      // Driver errors, JSON parse failures and paths may include customer data.
      console.error('Flow staging import failed. Check --input, DATABASE_URL, migration and --summary-out. Earlier batches may have committed. Replay the validated snapshot.')
      process.exitCode = 1
    })
}
