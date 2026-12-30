import { Client } from 'pg'
import { mirrorDrift,syncFlowAccountMirrors,type MirrorClaim } from './flow-account-mirror'

function options(args:string[]) {
  let mode:string|undefined,customerNo:string|undefined
  for (let n=0;n<args.length;n++) {
    const arg=args[n]
    if (!mode && (arg==='--apply' || arg==='--dry-run')) mode=arg
    else if (arg==='--customer-no' && !customerNo && /^CUS[0-9]+$/.test(args[n+1])) customerNo=args[++n]
    else throw new Error('Invalid arguments')
  }
  return {apply:mode==='--apply',customerNo}
}

async function main() {
  const {apply,customerNo}=options(process.argv.slice(2))
  if (!process.env.DATABASE_URL) throw new Error('Missing database')
  const db=new Client({connectionString:process.env.DATABASE_URL})
  await db.connect()
  // Bound transaction-local mailbox locks on full scans. Recheck all gates
  // under the same directory locks used by the worker before writing a page.
  const repairs:Awaited<ReturnType<typeof syncFlowAccountMirrors>>=[]
  let after=''
  try {
    if (!apply) await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    for (;;) {
      if (apply) {
        await db.query('BEGIN')
        await db.query("SET LOCAL lock_timeout = '5s'")
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended('d4u:flow-sync',0))")
        await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('d4u-flow:customer-mirror',0))")
        await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('d4u:customer-backfill',0))")
      }
      const {rows}=await db.query<MirrorClaim & {id:string}>(`SELECT i.id,i.customer_no flow_cus_id,i.email_normalized
        FROM public.d4u_customer_identity i JOIN public.customer c ON c.id=i.medusa_customer_id
        JOIN public.d4u_customer_profile p ON p.customer_no=i.customer_no
        LEFT JOIN public.d4u_flow_customer_staging s ON s.flow_cus_id=i.customer_no
        LEFT JOIN public.d4u_flow_customer_email e ON e.flow_cus_id=i.customer_no AND e.email_normalized=i.email_normalized
        WHERE i.id>$1 AND i.status='active' AND c.metadata->>'source'='flow_import' AND c.has_account AND c.deleted_at IS NULL
          AND ($2::text IS NULL OR i.customer_no=$2) AND ${mirrorDrift}
        ORDER BY i.id LIMIT 250`,[after,customerNo])
      repairs.push(...await syncFlowAccountMirrors(db,rows,apply))
      if (apply) await db.query('COMMIT')
      if (rows.length<250) break
      after=rows[rows.length-1].id
    }
    if (!apply) await db.query('COMMIT')
    console.log(JSON.stringify({eligible:repairs.length,changed:apply?repairs.length:0,repairs}))
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    await db.end()
  }
}

if (require.main===module) main().catch(()=>{
  console.error('Flow account repair failed. Check DATABASE_URL and [--dry-run | --apply] [--customer-no CUS...].')
  process.exitCode=1
})
