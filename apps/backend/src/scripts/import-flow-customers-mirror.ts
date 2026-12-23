// Standalone, pinned connection. No workflow, registration events, credentials or mailers.
// --input <private.ndjson> [--apply] [--revoke-missing] [--ensure-medusa-accounts]
import { parseArgs } from 'node:util'
import { Client } from 'pg'
import { readCandidates } from './import-flow-customers'
import { importCustomerMirror } from '../modules/customer-account/flow-customer-mirror-import'
import type { FlowCustomerProfile } from '../modules/customer-account/flow-customer-mirror'

export async function importMirrorFile(args:string[]) {
  const {values} = parseArgs({args,options:{
    input:{type:'string'}, apply:{type:'boolean'}, 'dry-run':{type:'boolean'},
    'revoke-missing':{type:'boolean'}, 'ensure-medusa-accounts':{type:'boolean'},
  }})
  if (!values.input || !process.env.DATABASE_URL || (values.apply && values['dry-run']))
    throw new Error('Invalid arguments')
  const rows = await readCandidates<FlowCustomerProfile>(values.input)
  const db = new Client({connectionString:process.env.DATABASE_URL})
  try {
    await db.connect()
    return await importCustomerMirror(db,rows,{apply:values.apply, revokeMissing:values['revoke-missing'],
      ensureAccounts:values['ensure-medusa-accounts']})
  } finally { await db.end() }
}

if (require.main === module) importMirrorFile(process.argv.slice(2)).then(result => console.log(JSON.stringify(result)))
  .catch(() => {
    console.error('Customer mirror import failed. Check options, private snapshot and database. Earlier batches may have committed.')
    process.exitCode = 1
  })
