import type { TrackingDatabase } from '../../modules/tracking/service'
import { enqueueWebsiteJob, websiteTransaction } from '../../worker/enqueue'
import { PRIORITY_STANDARD } from '../../worker/priorities'

export const TRACKING_TASK = 'tracking.deliver_outbox_event'
export const graphileTracking = () => process.env.TRACKING_DELIVERY_ENGINE==='graphile_worker'

type OutboxRef = {id:string;source:string;max_retries:number}
export function queueTracking(db: TrackingDatabase, row: OutboxRef,
  jobKeyMode: 'preserve_run_at'|'replace' = 'replace', runAt?: Date) {
  // Keep the existing parallel adapter fan-out and per-adapter success ledger.
  // Two server lanes and one Store lane leave capacity for other domains.
  const lane = row.source==='server' ? 'server_'+(row.id.charCodeAt(0)%2) : 'store'
  return enqueueWebsiteJob(db,TRACKING_TASK,{outbox_event_id:row.id},{
    jobKey:'tracking_outbox:'+row.id,jobKeyMode,priority:PRIORITY_STANDARD,
    queueName:'tracking:'+lane,maxAttempts:row.max_retries+1,runAt,
  })
}

// preserve_run_at alone can reset attempts or supersede a running job.
// Check the public jobs view under the outbox row lock before adding anything.
export function repairTracking(db: TrackingDatabase, subscription: string, limit: number, scheduled: boolean) {
  return websiteTransaction(db,async tx=>{
    const {rows} = await tx.query<OutboxRef>(`SELECT id,source,max_retries FROM d4u_tracking_outbox_event e
      WHERE status IN ('pending','failed','partial_failed') AND next_retry_at<=now()
        AND (lease_token IS NULL OR updated_at<=now()-interval '2 minutes')
        AND (NOT $2::boolean OR updated_at<=now()-interval '2 minutes')
        ${subscription}
        AND NOT EXISTS (SELECT 1 FROM graphile_worker.jobs j
          WHERE j.key='tracking_outbox:'||e.id AND (j.locked_at IS NOT NULL OR j.attempts<j.max_attempts))
      ORDER BY (source <> 'server'), next_retry_at, created_at, id
      LIMIT $1 FOR UPDATE OF e SKIP LOCKED`,[limit,scheduled])
    for (const row of rows) await queueTracking(tx,row,'preserve_run_at')
    return {processed:rows.length}
  })
}
