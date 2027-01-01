import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { Connection, Row } from '../modules/customization/store'
import { enqueueWebsiteJob, websiteTransaction } from '../worker/enqueue'
import { PRIORITY_CRITICAL, PRIORITY_HIGH } from '../worker/priorities'
import { mailDueSql } from './mail-outbox'
import { reviewNotification } from './notification-scan'

export const PAID_TASK = 'paid_notifications.deliver'
export const graphilePaid = () => process.env.PAID_NOTIFICATIONS_DELIVERY_ENGINE==='graphile_worker'
export const paidId = /^paid_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const paidPriority = (channel: string) =>
  channel==='customer_email' || channel==='queue' ? PRIORITY_CRITICAL : PRIORITY_HIGH

export async function queuePaid(tx: PoolClient, id: string, channel: string, runAt?: Date) {
  await enqueueWebsiteJob(tx,PAID_TASK,{record_id:id},{
    runAt,jobKey:'paid_notification:'+id,priority:paidPriority(channel),maxAttempts:3,
  })
}

// A caller may already own the transaction for a group of notices. Only
// the winning insert publishes a job. Terminal skips have no delivery.
export async function savePaidRecord(db: Connection,key: string,envelope: Row) {
  if (graphilePaid() && process.env.PAID_NOTIFICATIONS_ENABLED!=='true') return
  const id='paid_'+randomUUID()
  const insert=(client: Connection)=>client.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
    VALUES ($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING RETURNING id`,
    [id,key,JSON.stringify(envelope)])
  if (!graphilePaid() || envelope.state!=='pending') {
    await insert(db)
    return
  }
  await websiteTransaction(db,async tx=>{
    if ((await insert(tx)).rows.length) await queuePaid(tx,id,envelope.channel)
  })
}

// An abandoned Graphile lock can outlive the SMTP lease by hours. Close
// ambiguous sends even while their job is locked. A late writer loses its
// lease and can never turn an uncertain delivery into a retry.
export async function repairPaidJobs(pool: Pool,environment: string) {
  if (!graphilePaid() || process.env.PAID_NOTIFICATIONS_ENABLED!=='true') return
  const prefix='paid-notification:'+environment+':'
  await websiteTransaction(pool,async tx=>{
    const expired=await tx.query(`WITH stale AS (
        SELECT r.id FROM d4u_content_record r
        LEFT JOIN d4u_content_record p ON p.key=r.payload->>'depends_on' AND p.deleted_at IS NULL
        WHERE starts_with(r.key,$1) AND r.deleted_at IS NULL AND r.payload->>'state'='sending'
          AND r.payload->>'channel' IS DISTINCT FROM 'queue' AND ${mailDueSql}
        ORDER BY r.created_at,r.id LIMIT 25 FOR UPDATE OF r SKIP LOCKED
      ) UPDATE d4u_content_record r SET payload=(r.payload-'lease')||jsonb_build_object(
        'state','uncertain','last_error','SMTP_UNCONFIRMED','smtp_error',jsonb_build_object(
          'code','LEASE_EXPIRED','at',now(),'attempt',r.payload->'attempts')),updated_at=now()
        FROM stale WHERE r.id=stale.id RETURNING r.id`,[prefix])
    for (const row of expired.rows) await reviewNotification(tx,'paid-delivery',row.id,'smtp','LEASE_EXPIRED')

    // Never replace a live job (which could detach its key or reset backoff).
    const {rows}=await tx.query(`SELECT r.id,r.payload->>'channel' AS channel FROM d4u_content_record r
      LEFT JOIN d4u_content_record p ON p.key=r.payload->>'depends_on' AND p.deleted_at IS NULL
      WHERE starts_with(r.key,$1) AND r.deleted_at IS NULL
        AND r.id ~ $2
        AND (r.payload->>'state' IN ('pending','retry')
          OR (r.payload->>'state'='sending' AND r.payload->>'channel'='queue'))
        AND ${mailDueSql}
        AND NOT EXISTS (SELECT 1 FROM graphile_worker.jobs j WHERE j.key='paid_notification:'||r.id
          AND (j.locked_at IS NOT NULL OR j.attempts<j.max_attempts))
      ORDER BY r.created_at,r.id LIMIT 25 FOR UPDATE OF r SKIP LOCKED`,[prefix,paidId.source])
    for (const row of rows) await queuePaid(tx,row.id,row.channel)
  })
}
