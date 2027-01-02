import { createHash, randomUUID } from 'node:crypto'
import type { Readable } from 'node:stream'
import type { Transporter } from 'nodemailer'
import type { PoolClient } from 'pg'
import type { Connection, Row } from '../modules/customization/store'
import { validInvoiceEmail } from './invoice-note'
import { websiteTransaction } from '../worker/enqueue'
import { Quarantine, reviewNotification } from './notification-scan'
import { paidSmtpSettings } from './paid-smtp'
import { mailAttemptLimit, mailCode, mailRetrySeconds } from './mail-retry'

const codes=new Set(['EAUTH','EDNS','ECONNECTION','ETIMEDOUT','ESOCKET','ECONNRESET','ECONNREFUSED',
  'EPIPE','EENVELOPE','EMESSAGE','ETLS','EPROTOCOL','EABORT','EAI_AGAIN','ENOTFOUND','CONNECT_TIMEOUT','SOCKET_TIMEOUT','SMTP_NOT_SUBMITTED','SMTP_RECIPIENT_REJECTED'])
const commands=new Set(['CONN','EHLO','HELO','STARTTLS','AUTH','AUTH LOGIN','AUTH PLAIN','MAIL FROM','RCPT TO','DATA','QUIT'])
const timeouts=new Set(['CONNECT_TIMEOUT','GREETING_TIMEOUT','SOCKET_TIMEOUT','UPGRADE_TIMEOUT'])
// Never serialize the exception, SMTP response, envelope or command arguments.
function diagnostic(error:any,bodyRead:boolean|null) {
  const status=error?.responseCode
  return {
    code:codes.has(error?.code)?String(error.code):'UNKNOWN',
    command:commands.has(error?.command)?String(error.command):null,
    timeout:timeouts.has(error?.timeoutType)?String(error.timeoutType):null,
    response_code:Number.isInteger(status)&&status>=100&&status<600?Number(status):null,
    body_read:bodyRead,
  }
}
export class SmtpUnknown extends Error {
  constructor(message='SMTP_UNCONFIRMED',readonly detail:Row={code:'UNKNOWN'}) { super(message) }
}
class SmtpRejected extends Error {
  constructor(readonly detail:Row,reason='SMTP_RECIPIENT_REJECTED') { super(reason) }
}

// Each invoice/payment send owns a fresh non-pooled transport. CONN alone does
// not prove a failed connection: Nodemailer also reports it after sending DATA.
export async function sendMail(transport:Transporter,mail:Row,recipient:string) {
  let body:Readable|undefined
  const observed=typeof transport.use==='function'
  if (observed) transport.use('stream',(message,next)=>{
    message.message.processFunc(stream=>{body=stream;return stream})
    next()
  })
  let result
  try { result=await transport.sendMail(mail) }
  catch (error:any) {
    const info=diagnostic(error,observed ? (body ? body.readableDidRead??null : false) : null)
    const rejected=info.response_code!==null && info.response_code>=400 && info.command!=='QUIT' &&
      (info.body_read!==true || info.command==='DATA')
    const beforeData=info.body_read===false && !error?.response && !error?.responseCode &&
      (!error?.command || info.command==='CONN') && ['smtp_connect_jitter','smtp_connect_timeout'].includes(mailCode(info))
    if (!error?.accepted?.length) {
      if (beforeData || (info.body_read!==true && ['EAUTH','EDNS'].includes(info.code)))
        throw new SmtpRejected(info,'SMTP_NOT_SUBMITTED')
      if (rejected || (info.body_read===false && !error?.responseCode &&
          ['EENVELOPE','SMTP_RECIPIENT_REJECTED'].includes(info.code))) throw new SmtpRejected(info)
    }
    throw new SmtpUnknown('SMTP_UNCONFIRMED',info)
  }
  const matches=(list:unknown)=>Array.isArray(list)&&list.some(v=>typeof v==='string'&&v.toLowerCase()===recipient.toLowerCase())
  if (!matches(result?.accepted)) {
    if (matches(result?.rejected) && !result?.accepted?.length && !/^2\d\d\b/.test(result?.response??''))
      throw new SmtpRejected({code:'RECIPIENT_REJECTED'})
    throw new SmtpUnknown('SMTP did not accept the notification recipient',{code:'MISSING_ACK'})
  }
  return {accepted:true,message_id:result.messageId??mail.messageId}
}

export function smtpFailure(error:unknown) {
  if (error instanceof SmtpUnknown) return {state:'uncertain',last_error:'SMTP_UNCONFIRMED',smtp_error:error.detail}
  if (error instanceof SmtpRejected) return {state:'rejected',last_error:error.message,smtp_error:error.detail}
}

export function smtpLogCode(error: unknown) {
  const failure = smtpFailure(error)
  if (!failure) return 'smtp_failed'
  return failure.state === 'uncertain' ? 'smtp_unconfirmed' : mailCode(failure.smtp_error)
}

export async function sendOutboxMail(mail:Row,recipient:string) {
  const smtp=paidSmtpSettings()
  if (!smtp) throw new SmtpRejected({code:'SMTP_NOT_CONFIGURED'},'SMTP_NOT_SUBMITTED')
  const transport:Transporter=require('nodemailer').createTransport(smtp.options)
  try {
    return await sendMail(transport,{...mail,from:smtp.from,to:recipient},recipient)
  } finally {
    // A cleanup exception must never turn an accepted send into a retry.
    try { transport.close() } catch { console.warn('SMTP transport cleanup failed') }
  }
}

interface Options {
  prefix:'invoice-mail'|'paid-notification'
  environment:string
  invoice?:string
  recordId?:string
  scheduleRetry?:(tx:PoolClient,id:string,channel:string,runAt:Date)=>Promise<void>
  verify:(payload:Row)=>Promise<string|null>
  deliver:(payload:Row)=>Promise<unknown>
  onSettled?:(tx:Connection,info:{key:string;payload:Row;patch:Row;attempts:number})=>Promise<void>
  logger?:{warn(message:string):void}
}

// Shared by claim and repair so waiting copies and future retries cannot
// crowd ready mail out of a bounded sweep. Respect existing scheduled times.
export const mailDueSql = `CASE WHEN pg_input_is_valid(r.payload->>'next_at','timestamptz')
    THEN (r.payload->>'next_at')::timestamptz<=now() OR NOT isfinite((r.payload->>'next_at')::timestamptz) ELSE true END
  AND (r.payload->>'channel' IS DISTINCT FROM 'admin_copy' OR p.id IS NULL OR
    p.payload->>'channel' IS DISTINCT FROM 'customer' OR p.payload->>'state' NOT IN ('pending','retry','sending'))`

// Invalid JSON fields never take an unchecked SQL cast. Malformed jobs leave
// the live index on the first claim, including ones with broken dependencies.
export async function drainMailOutbox(db:Connection,options:Options) {
  let failures=0
  for (let i=0;i<(options.recordId?1:20);i++) {
    const lease=randomUUID()
    const {rows:[row]}=await db.query(`WITH candidate AS (
      SELECT r.id,r.payload->>'state' AS previous,p.payload->>'state' AS parent,
        CASE WHEN r.payload->>'attempts' ~ '^[0-9]{1,3}$' THEN (r.payload->>'attempts')::int END AS attempts,
        pg_input_is_valid(r.payload->>'next_at','timestamptz') AND isfinite(CASE
          WHEN pg_input_is_valid(r.payload->>'next_at','timestamptz') THEN (r.payload->>'next_at')::timestamptz END) AS valid_time
      FROM d4u_content_record r LEFT JOIN d4u_content_record p ON p.key=r.payload->>'depends_on' AND p.deleted_at IS NULL
      WHERE starts_with(r.key,$1) AND r.deleted_at IS NULL AND ($3::text IS NULL OR r.payload->>'invoice_number'=$3)
        AND coalesce(r.payload->>'state','') NOT IN ('sent','canceled','suppressed','failed','quarantined','uncertain','skipped')
        AND ($4::text IS NULL OR r.id=$4)
        AND ${mailDueSql}
      ORDER BY r.created_at,r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED
    ) UPDATE d4u_content_record r SET payload=(CASE WHEN jsonb_typeof(r.payload)='object' THEN r.payload ELSE '{}'::jsonb END)||
      jsonb_build_object('state','sending','lease',$2::text,'next_at',now()+interval '2 minutes','attempts',coalesce(c.attempts,0)+1),
      updated_at=now() FROM candidate c WHERE r.id=c.id RETURNING r.id,r.key,r.payload,c.previous,c.parent,c.valid_time,c.attempts`,
      [options.prefix+':'+options.environment+':',lease,options.invoice??null,options.recordId??null])
    if (!row) break
    const p=row.payload
    const started=Date.now()
    let patch:Row
    try {
      if (row.previous==='sending' && p.channel!=='queue') throw new SmtpUnknown(undefined,{code:'LEASE_EXPIRED'})
      const channels=options.prefix==='invoice-mail'?['customer','admin_copy']:['queue','email','on_hold_email','customer_email','customer_installment_failed','klarna_approved_email','klarna_failed_email','afterpay_approved_email','afterpay_failed_email']
      const body=p.mail??p.email_body
      if (!row.valid_time || row.attempts==null || row.attempts>=6 || !['pending','retry','sending'].includes(row.previous) ||
          !channels.includes(p.channel) || p.environment!==options.environment || !p.order_id ||
          p.message_id!==createHash('sha256').update(row.key).digest('hex') ||
          (p.channel!=='queue' && (!validInvoiceEmail(p.recipient??p.email??'') || !body?.subject || !body?.html)))
        throw new Quarantine('INVALID_ENVELOPE')
      if (p.channel!=='queue' && (row.attempts>=mailAttemptLimit ||
          (row.previous==='retry' && p.smtp_error && mailRetrySeconds(mailCode(p.smtp_error),row.attempts)===null))) {
        // A legacy retry can already have exhausted the new budget.
        patch={state:'failed',attempts:row.attempts,next_at:null}
      } else {
        const reason=p.channel==='admin_copy' && row.parent!=='sent'?'PARENT_NOT_SENT':await options.verify(p)
        if (reason) patch={state:'suppressed',last_error:reason}
        else {
          const receipt=await options.deliver(p)
          patch=(receipt as {suppressed?:boolean})?.suppressed?{state:'suppressed',last_error:'TEMPLATE_DISABLED'}:
            {state:'sent',sent_at:new Date().toISOString(),last_error:null,receipt}
        }
      }
    } catch (error) {
      const failure=smtpFailure(error)
      if (error instanceof Quarantine) patch={state:'quarantined',last_error:error.message}
      else if (failure?.state==='uncertain') patch=failure
      else {
        const queue=p.channel==='queue'
        const delay=queue ? (p.attempts>=6 ? null : 30*2**p.attempts)
          : mailRetrySeconds(mailCode(failure?.smtp_error ?? {}),p.attempts)
        patch={last_error:'DELIVERY_FAILED',...failure,state:delay===null?'failed':'retry',
          next_at:delay===null?null:new Date(Date.now()+delay*1000).toISOString()}
      }
      if (patch.smtp_error) patch.smtp_error={...patch.smtp_error,at:new Date().toISOString(),
        elapsed_ms:Date.now()-started,attempt:row.previous==='sending'?row.attempts:p.attempts}
    }
    if (patch.state!=='sent') failures++
    // Do not catch write-back failures as transport failures. The stale lease
    // above is the recovery path and never reissues an ambiguous SMTP send.
    const save=(client:Connection)=>client.query(`UPDATE d4u_content_record SET payload=(payload-'lease')||$2::jsonb,updated_at=now()
      WHERE id=$1 AND payload->>'lease'=$3 AND payload->>'state'='sending' RETURNING id`,[row.id,JSON.stringify(patch),lease])
    const runSettledSidecar = async () => {
      if (!options.onSettled) return
      try {
        await options.onSettled(db, {
          key: row.key,
          payload: p,
          patch,
          attempts: Number(p.attempts ?? row.attempts ?? 0),
        })
      } catch (auditError) {
        const code = (auditError as { code?: string })?.code ?? 'error'
        console.warn(`[mail-outbox] Best-effort audit skipped (${options.prefix}): ${code}`)
      }
    }
    if (options.prefix==='paid-notification' && options.recordId && patch.state==='uncertain') {
      let uncertainSaved = false
      await websiteTransaction(db,async tx=>{
        if ((await save(tx)).rows.length) {
          await reviewNotification(tx,'paid-delivery',row.id,'smtp',
            patch.smtp_error?.code==='LEASE_EXPIRED'?'LEASE_EXPIRED':'SMTP_UNCONFIRMED')
          uncertainSaved = true
        }
      })
      if (uncertainSaved) await runSettledSidecar()
      continue
    }
    // Publish the next attempt only if this lease won the write. The ledger
    // remains authoritative if a duplicate job or a repair sweep runs early.
    const schedule=options.scheduleRetry
    const saved=schedule && options.recordId && p.channel!=='queue' && patch.state==='retry'
      ? await websiteTransaction(db,async tx=>{
          const result=await save(tx)
          if (result.rows.length) await schedule(tx,row.id,p.channel,new Date(patch.next_at))
          return result
        })
      : await save(db)
    if (saved.rows.length) {
      await runSettledSidecar()
    }
    if (saved.rows.length && patch.smtp_error) {
      const number=String(p.order_no??p.invoice_number??'')
      options.logger?.warn(JSON.stringify({event:'smtp_delivery',outbox:options.prefix,state:patch.state,
        channel:typeof p.channel==='string' && /^[a-z_]{1,32}$/.test(p.channel)?p.channel:null,order:/^(INV-)?\d{1,18}$/.test(number)?number:null,
        message_id:createHash('sha256').update(row.key).digest('hex'),...patch.smtp_error}))
    }
  }
  if (failures) options.logger?.warn(`${options.prefix}: ${failures} suppressed, isolated or deferred deliveries`)
  return failures
}
