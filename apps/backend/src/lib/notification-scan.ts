import { businessEnvironment } from '../modules/payment-shared/environment'
import type { Connection, Row } from '../modules/customization/store'

export class Quarantine extends Error {}

export async function reviewNotification(db: Connection, job: string, id: string, revision: string, reason: string, retry=false) {
  await db.query(`INSERT INTO d4u_notification_review AS r
    (business_env,job,source_id,revision,reason,state,next_at)
    VALUES ($1,$2,$3,$4,$5,$6,now()+interval '1 minute')
    ON CONFLICT (business_env,job,source_id,revision) DO UPDATE SET
      attempts=r.attempts+1,reason=excluded.reason,updated_at=now(),
      state=CASE WHEN r.attempts>=5 THEN 'quarantined' ELSE excluded.state END,
      next_at=now()+interval '1 minute'*least(60,power(2,least(6,r.attempts)))`,
    [businessEnvironment(),job,id,revision,reason,retry?'retry':'quarantined'])
}

// A scan may race another worker. Source writes have unique business keys and the cursor
// advances by compare-and-set only after the page completes. Keep PG timestamp precision.
export async function scanNotifications(db: Connection, job: string, source: string, args: unknown[],
  visit: (row:Row)=>Promise<void>, logger: {warn(message:string):void}) {
  const key=[businessEnvironment(),job]
  await db.query('INSERT INTO d4u_notification_cursor(business_env,job) VALUES ($1,$2) ON CONFLICT DO NOTHING',key)
  const {rows:[cursor]}=await db.query(`SELECT last_at::text AS at,last_id FROM d4u_notification_cursor
    WHERE business_env=$1 AND job=$2`,key)
  const params=[...key,cursor.at,cursor.last_id]
  const {rows}=await db.query(`WITH source AS (${source})
    SELECT s.*,s.created_at::text AS cursor_at FROM source s
    WHERE ($3::timestamptz IS NULL OR (s.created_at,s.id)>($3,$4::text))
      AND NOT EXISTS (SELECT 1 FROM d4u_notification_review r WHERE r.business_env=$1 AND r.job=$2
        AND r.source_id=s.id AND r.revision=s.revision AND (r.state='quarantined' OR r.state='retry' AND r.next_at>now()))
    ORDER BY s.created_at,s.id LIMIT 100`,[...params,...args])
  let failures=0
  for (const row of rows) {
    try {
      await visit(row)
      await db.query(`UPDATE d4u_notification_review SET state='resolved',updated_at=now()
        WHERE business_env=$1 AND job=$2 AND source_id=$3 AND revision=$4 AND state='retry'`,[...key,row.id,row.revision])
    } catch (error) {
      failures++
      const permanent=error instanceof Quarantine
      await reviewNotification(db,job,row.id,row.revision,permanent?error.message:'SOURCE_UNAVAILABLE',!permanent)
    }
  }
  const last=rows.length===100 ? rows.at(-1) : null
  await db.query(`UPDATE d4u_notification_cursor SET last_at=$5,last_id=$6,updated_at=now()
    WHERE business_env=$1 AND job=$2 AND last_at IS NOT DISTINCT FROM $3 AND last_id IS NOT DISTINCT FROM $4`,
    [...params,last?.cursor_at??null,last?.id??null])
  if (failures) logger.warn(`${job} reconciliation isolated ${failures} of ${rows.length} records`)
  return {scanned:rows.length,failures}
}
