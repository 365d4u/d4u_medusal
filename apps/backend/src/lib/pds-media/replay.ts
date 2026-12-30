import { parseArgs } from 'node:util'
import { Pool } from 'pg'
import { loadStages } from '../../modules/customer-account/pds-order-media-plan'
import { websiteTransaction } from '../../worker/enqueue'
import { guard, internalFile, skipInternalFile } from './commit'
import { queueFile } from './tasks'
import { adminLatestAt, stageDigests } from './versioning'

const skipped = "status='skipped_protected' AND last_error='skipped_protected_admin_stage'"

export async function replay(db:Pool,order:string|null,apply:boolean) {
  const {rows} = await db.query(`SELECT DISTINCT order_no FROM d4u_pds_media_file
    WHERE ${skipped} AND ($1::text IS NULL OR order_no=$1) ORDER BY order_no`,[order])
  let count = 0
  for (const {order_no} of rows) {
    count += await websiteTransaction(db,async tx=>{
      if (apply) await tx.query('SELECT id FROM d4u_order WHERE upper(btrim(order_no))=$1 ORDER BY id FOR UPDATE',[order_no])
      else await tx.query('SET TRANSACTION READ ONLY')
      const lookup = await loadStages(tx,[order_no])
      const {rows:files} = await tx.query(`SELECT * FROM d4u_pds_media_file WHERE ${skipped} AND order_no=$1
        ORDER BY source_updated_at,pds_file_id`+(apply?' FOR UPDATE':''),[order_no])
      let eligible = 0
      for (const f of files) {
        if (internalFile(f)) {
          if (apply) await skipInternalFile(tx,f)
          continue
        }
        const state = lookup(order_no,f.stage_bucket)
        if (!state || adminLatestAt(state)===-Infinity || guard(state,f.source_updated_at) ||
          stageDigests(state).has(f.r2_sha256)) continue
        eligible++
        if (!apply) continue
        const {rows:[row]} = await tx.query(`UPDATE d4u_pds_media_file SET status='pending',generation=gen_random_uuid(),
          last_error=NULL,retries=0,processor_job_id=NULL,processor_slot=NULL,r2_key=NULL,r2_sha256=NULL,
          bytes=NULL,width=NULL,height=NULL,duration_ms=NULL,updated_at=now()
          WHERE drive_id=$1 AND pds_file_id=$2 AND generation=$3 AND ${skipped} RETURNING generation`,
          [f.drive_id,f.pds_file_id,f.generation])
        await queueFile(tx,{drive:f.drive_id,id:f.pds_file_id,generation:row.generation,count:0,busyCount:0})
      }
      return eligible
    })
  }
  return count
}

async function main() {
  const {values:v} = parseArgs({options:{'order-no':{type:'string'},all:{type:'boolean'},
    'dry-run':{type:'boolean'},apply:{type:'boolean'}}})
  const order = v['order-no']?.trim().toUpperCase()
  if (!!v.apply===!!v['dry-run'] || !!v.all===(order!==undefined) ||
    (order!==undefined && !/^[A-Z0-9#_-]{1,64}$/.test(order)) || !process.env.DATABASE_URL) throw Error()
  const db = new Pool({connectionString:process.env.DATABASE_URL})
  try {
    const count = await replay(db,order ?? null,!!v.apply)
    console.log(JSON.stringify({mode:v.apply?'apply':'dry-run',count}))
  } finally { await db.end() }
}

if (require.main===module) main().catch(()=>{
  console.error('PDS replay failed. Check DATABASE_URL and (--dry-run | --apply) (--order-no ORDER | --all)')
  process.exitCode = 1
})
