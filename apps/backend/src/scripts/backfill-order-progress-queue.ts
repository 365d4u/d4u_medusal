import { parseArgs } from 'node:util'
import { Client } from 'pg'
import type { ExecArgs } from '@medusajs/framework/types'
import { backfillOrderProgressQueue } from '../modules/customer-account/progress-queue-backfill'

async function run(args:string[]) {
  const {values}=parseArgs({args,options:{apply:{type:'boolean'},'dry-run':{type:'boolean'}}})
  if (values.apply && values['dry-run']) throw new Error('Choose either --apply or --dry-run')
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
  const db=new Client({connectionString:process.env.DATABASE_URL})
  await db.connect()
  try {
    console.log(JSON.stringify(await backfillOrderProgressQueue(db,values.apply===true)))
  } finally { await db.end() }
}

export default async function backfill({args}:ExecArgs) { await run(args) }
if (require.main===module) run(process.argv.slice(2)).catch(error=>{
  console.error('Progress queue backfill failed',error.code??error.message)
  process.exitCode=1
})
