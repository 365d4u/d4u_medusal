// Run standalone AFTER a complete staging refresh, with a fresh private customer export.
// node .medusa/server/src/scripts/import-flow-customers.js --input <file> --dry-run
// Repeat with --apply --batch-id <run> --limit 50, then omit --limit on the same file.
// The Flow directory and order imports are separate. Repeat this step after each raw
// staging import, which cannot on its own recognize cleaned B3 addresses.
// No server bootstrap, Customer workflow, registration tracking, mailer or auth writes.
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, unlink } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { Client } from 'pg'
import { importFlowCustomers } from '../modules/customer-account/flow-customer-import'
import type { FlowCustomerCandidate } from '../modules/customer-account/flow-customer-candidates'

export async function readCandidates<T = FlowCustomerCandidate>(path:string) {
  const file = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || (info.mode & 0o077) !== 0 || info.size > 32*1024*1024)
      throw new Error('Expected a private snapshot')
    const data = await file.readFile('utf8')
    const rows: T[] = []
    for (const line of data.split('\n')) if (line.trim()) rows.push(JSON.parse(line))
    return rows
  } finally { await file.close() }
}

export async function importCustomersFile(args:string[]) {
  const { values } = parseArgs({args, options:{
    input:{type:'string'}, apply:{type:'boolean'}, 'dry-run':{type:'boolean'}, limit:{type:'string'},
    'batch-id':{type:'string'}, 'summary-out':{type:'string'},
  }})
  const path = values.input
  const output = values['summary-out']
  if (!path || !process.env.DATABASE_URL || (values.apply && values['dry-run']) ||
      (values.limit !== undefined && !/^[1-9]\d*$/.test(values.limit))) throw new Error('Invalid arguments')
  const rows = await readCandidates(path)
  const db = new Client({connectionString:process.env.DATABASE_URL})
  const report = output ? await open(output,'wx',0o600) : null
  try {
    await db.connect()
    const summary = await importFlowCustomers(db,rows,{
      apply:values.apply, batchId:values['batch-id'] ?? randomUUID(),
      limit:values.limit ? Number(values.limit) : undefined,
    })
    if (report) await report.writeFile(JSON.stringify(summary,null,2)+'\n')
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
  importCustomersFile(process.argv.slice(2)).then(summary => {
    console.log(JSON.stringify(summary))
    if (summary.stopped || summary.blocked_conflict) process.exitCode = 1
  }).catch(() => {
    // Input rows, paths, pg details and constraint errors may contain personal data.
    console.error('Flow customer import failed. Check options, private snapshot and database. Earlier batches may have committed.')
    process.exitCode = 1
  })
}
