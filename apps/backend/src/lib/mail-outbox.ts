import { createHash, randomUUID } from 'node:crypto'
import type { Connection, Row } from '../modules/customization/store'
import { validInvoiceEmail } from './invoice-note'
import { Quarantine } from './notification-scan'

// Only an explicit rejection is safe to retry. A timeout during DATA or a lost
// database acknowledgement can follow successful SMTP acceptance.
export class SmtpUnknown extends Error {}
export async function sendMail(transport:any,mail:Row,recipient:string) {
  let result
  try { result=await transport.sendMail(mail) }
  catch (error:any) {
    if (error?.responseCode>=400 && error.responseCode<600 || ['EAUTH','EDNS','ECONNECTION'].includes(error?.code))
      throw new Error('SMTP_RECIPIENT_REJECTED')
    throw new SmtpUnknown('SMTP_UNCONFIRMED')
  }
  if (!result.accepted?.some((v:string)=>v.toLowerCase()===recipient.toLowerCase()))
    throw new Error('SMTP did not accept the notification recipient')
  return {accepted:true,message_id:result.messageId??mail.messageId}
}

interface Options {
  prefix:'invoice-mail'|'paid-notification'
  environment:string
  invoice?:string
  verify:(payload:Row)=>Promise<string|null>
  deliver:(payload:Row)=>Promise<unknown>
  logger?:{warn(message:string):void}
}

// Invalid JSON fields never take an unchecked SQL cast. Malformed jobs leave
// the live index on the first claim, including ones with broken dependencies.
export async function drainMailOutbox(db:Connection,options:Options) {
  let failures=0
  for (let i=0;i<20;i++) {
    const lease=randomUUID()
    const {rows:[row]}=await db.query(`WITH candidate AS (
      SELECT r.id,r.payload->>'state' AS previous,p.payload->>'state' AS parent,
        CASE WHEN r.payload->>'attempts' ~ '^[0-9]{1,3}$' THEN (r.payload->>'attempts')::int END AS attempts,
        pg_input_is_valid(r.payload->>'next_at','timestamptz') AND isfinite(CASE
          WHEN pg_input_is_valid(r.payload->>'next_at','timestamptz') THEN (r.payload->>'next_at')::timestamptz END) AS valid_time
      FROM d4u_content_record r LEFT JOIN d4u_content_record p ON p.key=r.payload->>'depends_on' AND p.deleted_at IS NULL
      WHERE starts_with(r.key,$1) AND r.deleted_at IS NULL AND ($3::text IS NULL OR r.payload->>'invoice_number'=$3)
        AND coalesce(r.payload->>'state','') NOT IN ('sent','canceled','suppressed','failed','quarantined','uncertain','skipped')
        AND CASE WHEN pg_input_is_valid(r.payload->>'next_at','timestamptz')
          THEN (r.payload->>'next_at')::timestamptz<=now() OR NOT isfinite((r.payload->>'next_at')::timestamptz) ELSE true END
        AND (r.payload->>'channel' IS DISTINCT FROM 'admin_copy' OR p.id IS NULL OR
          p.payload->>'channel' IS DISTINCT FROM 'customer' OR p.payload->>'state' NOT IN ('pending','retry','sending'))
      ORDER BY r.created_at,r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED
    ) UPDATE d4u_content_record r SET payload=(CASE WHEN jsonb_typeof(r.payload)='object' THEN r.payload ELSE '{}'::jsonb END)||
      jsonb_build_object('state','sending','lease',$2::text,'next_at',now()+interval '2 minutes','attempts',coalesce(c.attempts,0)+1),
      updated_at=now() FROM candidate c WHERE r.id=c.id RETURNING r.id,r.key,r.payload,c.previous,c.parent,c.valid_time,c.attempts`,
      [options.prefix+':'+options.environment+':',lease,options.invoice??null])
    if (!row) break
    const p=row.payload
    let patch:Row
    try {
      if (row.previous==='sending' && p.channel!=='queue') throw new SmtpUnknown()
      const channels=options.prefix==='invoice-mail'?['customer','admin_copy']:['queue','email','on_hold_email','customer_email','customer_installment_failed','klarna_approved_email','klarna_failed_email','afterpay_approved_email','afterpay_failed_email']
      const body=p.mail??p.email_body
      if (!row.valid_time || row.attempts==null || row.attempts>=6 || !['pending','retry','sending'].includes(row.previous) ||
          !channels.includes(p.channel) || p.environment!==options.environment || !p.order_id ||
          p.message_id!==createHash('sha256').update(row.key).digest('hex') ||
          (p.channel!=='queue' && (!validInvoiceEmail(p.recipient??p.email??'') || !body?.subject || !body?.html)))
        throw new Quarantine('INVALID_ENVELOPE')
      const reason=p.channel==='admin_copy' && row.parent!=='sent'?'PARENT_NOT_SENT':await options.verify(p)
      if (reason) patch={state:'suppressed',last_error:reason}
      else {
        const receipt=await options.deliver(p)
        patch={state:'sent',sent_at:new Date().toISOString(),last_error:null,receipt}
      }
    } catch (error) {
      if (error instanceof SmtpUnknown) patch={state:'uncertain',last_error:'SMTP_UNCONFIRMED'}
      else if (error instanceof Quarantine) patch={state:'quarantined',last_error:error.message}
      else patch={state:p.attempts>=6?'failed':'retry',last_error:'DELIVERY_FAILED',
        next_at:new Date(Date.now()+30000*2**p.attempts).toISOString()}
    }
    if (patch.state!=='sent') failures++
    // Do not catch write-back failures as transport failures. The stale lease
    // above is the recovery path and never reissues an ambiguous SMTP send.
    await db.query(`UPDATE d4u_content_record SET payload=(payload-'lease')||$2::jsonb,updated_at=now()
      WHERE id=$1 AND payload->>'lease'=$3 AND payload->>'state'='sending'`,[row.id,JSON.stringify(patch),lease])
  }
  if (failures) options.logger?.warn(`${options.prefix}: ${failures} suppressed, isolated or deferred deliveries`)
  return failures
}
