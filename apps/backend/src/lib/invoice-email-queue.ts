import type { Pool, PoolClient } from 'pg'
import { enqueueWebsiteJob, websiteTransaction } from '../worker/enqueue'
import { PRIORITY_HIGH } from '../worker/priorities'
import { mailDueSql } from './mail-outbox'

export const INVOICE_TASK = 'invoice.send_email'
export const graphileInvoice = () => process.env.INVOICE_EMAIL_DELIVERY_ENGINE==='graphile_worker'

// Both producers hold the ledger row lock. Replacing an active job could
// detach its key, and replacing a scheduled one would reset its attempts.
const missingJob = `NOT EXISTS (SELECT 1 FROM graphile_worker.jobs j
  WHERE j.key='invoice_email:'||r.id AND (j.locked_at IS NOT NULL OR j.attempts<j.max_attempts))`

export async function queueInvoice(tx: PoolClient, id: string, runAt?: Date) {
  await enqueueWebsiteJob(tx,INVOICE_TASK,{record_id:id},{
    runAt,priority:PRIORITY_HIGH,jobKey:'invoice_email:'+id,queueName:'invoice_email',maxAttempts:3,
  })
}

export async function queueInvoiceRecord(tx: PoolClient,id: string) {
  const result = await tx.query(`SELECT 1 FROM d4u_content_record r WHERE r.id=$1
    AND r.payload->>'state' IN ('pending','retry') AND ${missingJob}`,[id])
  if (result.rowCount) await queueInvoice(tx,id)
}

// SMTP retries belong to the ledger. Also recover expired leases through
// the normal claim path, which marks them uncertain without sending again.
export function repairInvoiceJobs(pool: Pool,environment: string) {
  return websiteTransaction(pool,async tx=>{
    const {rows} = await tx.query(`SELECT r.id FROM d4u_content_record r
      LEFT JOIN d4u_content_record p ON p.key=r.payload->>'depends_on' AND p.deleted_at IS NULL
      WHERE starts_with(r.key,$1) AND r.deleted_at IS NULL
        AND r.payload->>'state' IN ('pending','retry','sending')
        AND ${mailDueSql} AND ${missingJob}
      ORDER BY r.created_at,r.id LIMIT 25 FOR UPDATE OF r SKIP LOCKED`,['invoice-mail:'+environment+':'])
    for (const row of rows) await queueInvoice(tx,row.id)
  })
}
