// Pinned PostgreSQL connection only. No container, subscribers, mail or tracking.
import { parseArgs } from 'node:util'
import { Client } from 'pg'
import { syncCustomerAccounts } from '../modules/customer-account/customer-sync'

export async function syncCustomerNamesAndAccounts(args:string[]) {
  const {values} = parseArgs({args,options:{apply:{type:'boolean'},'dry-run':{type:'boolean'}}})
  if (!process.env.DATABASE_URL || (values.apply && values['dry-run'])) throw new Error('Invalid arguments')
  const db = new Client({connectionString:process.env.DATABASE_URL})
  try {
    await db.connect()
    if (values.apply) {
      // Same lock order as backfill. Session locks are released on disconnect.
      await db.query("SELECT pg_advisory_lock(hashtextextended('d4u:customer-backfill',0))")
      await db.query("SELECT pg_advisory_lock_shared(hashtextextended('d4u-flow:customer-mirror',0))")
    } else await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const result = await syncCustomerAccounts(db,!!values.apply)
    if (!values.apply) await db.query('COMMIT')
    return {mode:values.apply?'apply':'dry-run',...result}
  } finally { await db.end() }
}

if (require.main===module) syncCustomerNamesAndAccounts(process.argv.slice(2))
  .then(summary=>console.log(JSON.stringify(summary)))
  .catch(()=>{console.error(JSON.stringify({error:'CUSTOMER_SYNC_FAILED'}));process.exitCode=1})
