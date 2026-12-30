import { Client } from 'pg'
import { refreshPrimary } from './flow-sync-customers'
import { lockFlowAccounts,retireFlowShells } from './flow-sync-retirement'

async function main() {
  const [mode,...extra]=process.argv.slice(2)
  if (!process.env.DATABASE_URL || extra.length || !['--dry-run','--apply'].includes(mode))
    throw new Error('Invalid configuration')
  const apply=mode==='--apply'
  const db=new Client({connectionString:process.env.DATABASE_URL})
  await db.connect()
  try {
    await db.query(apply?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    if (apply) await db.query("SELECT pg_advisory_xact_lock(hashtextextended('d4u:flow-sync',0))")
    const state=await lockFlowAccounts(db,null,[],apply)
    const {winners,...stats}=await retireFlowShells(db,state,null,[],apply)
    if (winners.length) await refreshPrimary(db,winners)
    await db.query('COMMIT')
    console.log(JSON.stringify({mode,...stats,customers:winners.length}))
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    await db.end()
  }
}

if (require.main===module) main().catch(()=>{
  // Database errors can include addresses and other private row values.
  console.error('Flow shell repair failed. Check DATABASE_URL and specify --dry-run or --apply.')
  process.exitCode=1
})
