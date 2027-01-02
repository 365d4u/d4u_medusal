import type { Pool, PoolClient } from 'pg'
import { websiteTransaction } from '../worker/enqueue'
import { graphileInvoice, queueInvoice, queueInvoiceRecord, repairInvoiceJobs } from './invoice-email-queue'
import { authoritativeOrder, internalAccess } from '../modules/customization/order-authority'
import { Quarantine, scanNotifications } from './notification-scan'
import { deliverBusinessEmail } from './comms/email'
import { drainMailOutbox } from './mail-outbox'
import {customizedMail} from './email-management'
import { randomUUID,createHash } from 'node:crypto'
import { database } from '../modules/payment-shared/security'
import { buildInvoiceEmailTemplate, invoiceCopyEmail, invoiceEmailText } from './invoice-email-template'
import { mailEscape as esc } from './mail-escape'
import { validInvoiceEmail } from './invoice-note'
import { loadInvoiceEmailView } from './paid-order-reader'
import { findD4uInvoiceById, hasD4uInvoiceTable, isD4uInvoiceId, recordInvoiceAuditBestEffort } from './invoice-pg'
import { parseUnifiedInvoiceDisplayId } from '../shared/contracts'
const db=()=>database(process.env.DATABASE_URL!)
export function invoiceEmailSettings(env:NodeJS.ProcessEnv=process.env){
 const origin=new URL(env.STOREFRONT_URL||'http://invalid'),environment=env.BUSINESS_ENVIRONMENT
 if(environment==='test'&&origin.hostname!=='testmedusa.365d4u.com'||environment==='production'&&!['medusa.365d4u.com','www.365d4u.com','365d4u.com'].includes(origin.hostname)||!['test','production'].includes(environment||''))throw Error('Invalid invoice email environment')
 return {environment,origin:origin.origin,copy_to:environment==='production'?'salted_fish@foxmail.com':'zsc@365d4u.top'}
}
export function invoiceMailKey(environment:string,number:string|number,recipient:string,channel='customer'){
 return `invoice-mail:${environment}:${number}:${channel}:${createHash('sha256').update(recipient.toLowerCase()).digest('hex')}`
}
export function renderInvoiceEmail(invoice:any,origin:string){
 const link=new URL(invoice.payment_url)
 const shared=/^\/payit\/([1-9]\d*)\/wc_order_[A-Za-z0-9]{13}$/.exec(link.pathname)
 const valid=shared ? shared[1]===String(invoice.display_id) :
   link.pathname.startsWith('/pay/') && parseUnifiedInvoiceDisplayId(link.pathname.slice('/pay/'.length))===Number(invoice.display_id)
 if(invoice.payment_url!==origin+link.pathname||!valid)throw Error('Invalid invoice email payment URL')
 const price = '$' + Number(invoice.amount).toFixed(2)
 const products = invoice.items.map((i:any) => `${i.title} × ${i.quantity}`).join(', ')
 const note = String(invoice.customer_note || '').trim()
 const values: Record<string, string> = {
   ORDER_ID: esc(invoice.display_id), PAY_URL: esc(link.href), PRICE: price, PRODUCT: esc(products),
   NOTE: esc(note).replace(/\r\n?|\n/g, '<br>'), SITE_URL: esc(origin),
 }
 return {
   subject: `Invoice #${invoice.display_id}`,
   html: buildInvoiceEmailTemplate().replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => values[key] ?? ''),
   text: invoiceEmailText(invoice.display_id, price, products, note, link.href, origin),
 }
}
export interface EnqueueInvoiceEmailOptions {
 tx?: PoolClient
 beforeTx?: (tx: PoolClient) => Promise<void>
 onTx?: (tx: PoolClient) => Promise<void>
}
export async function enqueueInvoiceEmail(record:any,invoice:any,resendKey?:string,options?:EnqueueInvoiceEmailOptions){
 if(process.env.INVOICE_EMAIL_ENABLED!=='true'||!record.invoice_email_enabled||!record.invoice_email_recipient)return false
 const settings=invoiceEmailSettings(),recipient=String(record.invoice_email_recipient).toLowerCase()
 if(!validInvoiceEmail(recipient))throw Error('Invalid invoice recipient')
 const keyFor=(channel:string)=>invoiceMailKey(settings.environment!,record.display_id,recipient,channel)+(resendKey?':resend:'+resendKey:'')
 const customerKey=keyFor('customer'),mail=await customizedMail('invoice',{ORDER_ID:invoice.display_id,PAY_URL:invoice.payment_url,PRICE:'$'+Number(invoice.amount).toFixed(2),AMOUNT:'USD '+Number(invoice.amount).toFixed(2),PRODUCT:invoice.items.map((i:any)=>`${i.title} × ${i.quantity}`).join(', '),NOTE:invoice.customer_note||'',SITE_URL:settings.origin,EMAIL:recipient},renderInvoiceEmail(invoice,settings.origin))
 // Render both templates before opening the transaction. Template reads use the pool.
 const envelopes:Array<{values:string[];channel:string;key:string}>=[]
 const worker=graphileInvoice()
 const transactional=Boolean(worker || options?.tx || options?.beforeTx || options?.onTx)
 const auditEnqueued=(client:Pool|PoolClient,channel:string,key:string,inTransaction:boolean)=>recordInvoiceAuditBestEffort(client,{
  invoiceId:String(record.order_id),
  invoiceNumber:String(record.display_id),
  source:'invoice_email',
  operation:'ENQUEUED',
  actor:resendKey?'invoice_email_resend':'invoice_email',
  beforeValue:null,
  afterValue:{
   invoice_id:String(record.order_id),
   order_id:String(record.order_id),
   invoice_number:String(record.display_id),
   channel,
   state:'pending',
   attempts:0,
   sent_at:null,
   last_error:null,
  },
  eventKey:`invoice-mail-audit:${key}:enqueued`,
 },{inTransaction,label:'invoice-email:enqueued'})
 for(const channel of ['customer','admin_copy']){
  const target=channel==='customer'?recipient:settings.copy_to,key=keyFor(channel)
  const payload={environment:settings.environment,order_email:String(invoice.email||'').trim().toLowerCase(),contact_version:Number(record.contact_version||0),order_id:record.order_id,invoice_number:String(record.display_id),channel,recipient:target,customer_recipient:recipient,depends_on:channel==='admin_copy'?customerKey:null,state:'pending',attempts:0,next_at:new Date().toISOString(),message_id:createHash('sha256').update(key).digest('hex'),mail:channel==='customer'?mail:invoiceCopyEmail(record.display_id,recipient,Number(invoice.amount).toFixed(2),mail)}
  if(channel==='admin_copy')payload.mail=await customizedMail('invoice_copy',{ORDER_ID:record.display_id,EMAIL:recipient,AMOUNT:'USD '+Number(invoice.amount).toFixed(2)},payload.mail)
  const values=['invmail_'+randomUUID(),key,JSON.stringify(payload)]
  if(transactional) envelopes.push({values,channel,key})
  else {
   await saveEnvelope(db(),values)
   await auditEnqueued(db(),channel,key,false)
  }
 }
 if(transactional) {
  await websiteTransaction(options?.tx ?? db(),async tx=>{
   if(options?.beforeTx) await options.beforeTx(tx)
   for(const item of envelopes){
    const {rows:[row]}=await saveEnvelope(tx,item.values)
    if(options?.tx) await auditEnqueued(tx,item.channel,item.key,true)
    if(worker) await queueInvoiceRecord(tx,row.id)
   }
   if(options?.onTx) await options.onTx(tx)
  })
  if(!options?.tx) {
   for(const item of envelopes) await auditEnqueued(db(),item.channel,item.key,false)
  }
 }
 return true
}
function saveEnvelope(client:Pool|PoolClient,values:string[]){
 return client.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now())
   ON CONFLICT(key) WHERE deleted_at IS NULL DO UPDATE SET payload=CASE
     WHEN d4u_content_record.payload->>'state'='canceled' THEN EXCLUDED.payload
     WHEN d4u_content_record.payload->>'state' IN ('pending','retry') THEN
       d4u_content_record.payload||jsonb_build_object('mail',EXCLUDED.payload->'mail',
         'contact_version',EXCLUDED.payload->'contact_version','order_email',EXCLUDED.payload->'order_email')
     ELSE d4u_content_record.payload END RETURNING id`,values)
}
export async function deliverInvoiceEmail(envelope:any){
 const settings=invoiceEmailSettings()
 if(envelope.environment!==settings.environment||!validInvoiceEmail(envelope.recipient)||!['customer','admin_copy'].includes(envelope.channel)||envelope.channel==='admin_copy'&&envelope.recipient!==settings.copy_to)throw Error('Invoice email target mismatch')
 const {subject,html,text}=envelope.mail
 return deliverBusinessEmail(envelope,envelope.recipient,{subject,html,text,
   messageId:`<${envelope.message_id}@${new URL(settings.origin).hostname}>`})
}
export async function drainInvoiceEmails(deliver:(p:any)=>Promise<unknown>=deliverInvoiceEmail,onlyInvoice?:string,logger?:any) {
  if(graphileInvoice() || process.env.INVOICE_EMAIL_ENABLED!=='true') return
  return processInvoiceMail(db(),deliver,onlyInvoice,logger)
}

export async function consumeInvoiceEmail(pool:Pool,recordId:string){
  if(!graphileInvoice() || process.env.INVOICE_EMAIL_ENABLED!=='true') return
  return processInvoiceMail(pool,deliverInvoiceEmail,undefined,undefined,recordId)
}

async function processInvoiceMail(pool:Pool,deliver:(p:any)=>Promise<unknown>,onlyInvoice?:string,logger?:any,recordId?:string){
  const settings=invoiceEmailSettings()
  return drainMailOutbox(pool,{prefix:'invoice-mail',environment:settings.environment!,recordId,invoice:onlyInvoice,logger,deliver,
    scheduleRetry:(tx,id,_channel,runAt)=>queueInvoice(tx,id,runAt),
    onSettled:async(tx,{key,payload,patch,attempts})=>{
      if(!payload.order_id || !payload.invoice_number) return
      const state=String(patch.state ?? 'unknown')
      await recordInvoiceAuditBestEffort(tx,{
        invoiceId:String(payload.order_id),
        invoiceNumber:String(payload.invoice_number),
        source:'invoice_email',
        operation:state.toUpperCase(),
        actor:'invoice_email',
        beforeValue:{
          invoice_id:String(payload.order_id),
          invoice_number:String(payload.invoice_number),
          channel:payload.channel ?? null,
          state:'sending',
        },
        afterValue:{
          invoice_id:String(payload.order_id),
          order_id:String(payload.order_id),
          invoice_number:String(payload.invoice_number),
          channel:payload.channel ?? null,
          state,
          attempts,
          sent_at:patch.sent_at ?? null,
          last_error:patch.last_error ?? null,
        },
        eventKey:`invoice-mail-audit:${key}:${state}:a${attempts}`,
      },{label:'invoice-email:settled'})
    },
    verify:async p=>{
      if (isD4uInvoiceId(p.order_id)) {
        const inv = await findD4uInvoiceById(pool, p.order_id)
        if (!inv || String(inv.display_id) !== String(p.invoice_number) || !inv.invoice_email_enabled ||
            inv.email !== p.customer_recipient || Number(inv.contact_version || 0) !== Number(p.contact_version || 0) ||
            p.recipient !== (p.channel === 'customer' ? inv.email : settings.copy_to)) return 'RECIPIENT_CHANGED'
        if (p.channel === 'admin_copy') return null
        if (inv.status === 'canceled') return 'ORDER_CANCELLED'
        if (inv.status === 'refunded' || (inv.captured_cents > 0 && inv.refunded_cents >= inv.captured_cents)) return 'FULL_REFUND'
        if (inv.captured_cents > 0 || inv.status === 'paid') return 'PAYMENT_RECEIVED'
        if (p.order_email !== String(inv.email ?? '').trim().toLowerCase()) return 'OWNER_CHANGED'
        return null
      }
      const {rows:[r]}=await pool.query(`SELECT i.payload,o.email AS order_email FROM d4u_content_record i
        JOIN "order" o ON o.id=i.payload->>'order_id' AND o.deleted_at IS NULL WHERE i.key=$1 AND i.deleted_at IS NULL`,
        ['invoice:'+p.invoice_number])
      const record=r?.payload
      if (!record || record.order_id!==p.order_id || !record.invoice_email_enabled ||
          record.invoice_email_recipient!==p.customer_recipient || Number(record.contact_version||0)!==Number(p.contact_version||0) ||
          p.recipient!==(p.channel==='customer'?record.invoice_email_recipient:settings.copy_to)) return 'RECIPIENT_CHANGED'
      if (p.channel==='admin_copy') return null
      const row=await authoritativeOrder(pool,p.order_id,internalAccess)
      if (row.order_status==='cancelled' || ['canceled','cancelled'].includes(row.native_status)) return 'ORDER_CANCELLED'
      if (row.refund_status==='full') return 'FULL_REFUND'
      if (Number(row.captured)>0) return 'PAYMENT_RECEIVED'
      if ((record.owner_id??null)!==(row.customer_id??null) || p.order_email!==String(r.order_email??'').trim().toLowerCase())
        return 'OWNER_CHANGED'
      if (row.order_kind!=='invoice' || row.order_status!=='active' || row.display_id!==p.invoice_number ||
          row.payment_status!=='unpaid' || !row.priced || row.busy_id || row.open_authorization ||
          row.reasons.some((reason:string)=>reason!=='INVOICE_MANUAL')) return 'LEDGER_REVIEW'
      return null
    }})
}

async function invoiceEmailReconcileSourceSql(conn: Pool) {
  const hasD4u = await hasD4uInvoiceTable(conn)
  const d4uBranch = hasD4u ? `
      UNION ALL
      SELECT di.id,
        jsonb_build_object(
          'storage_backend', 'd4u_invoice',
          'order_id', di.id,
          'display_id', di.display_id,
          'token', di.access_token,
          'amount', di.amount_cents / 100.0,
          'currency_code', di.currency_code,
          'email', di.recipient_email,
          'invoice_email_recipient', di.recipient_email,
          'invoice_email_enabled', di.invoice_email_enabled,
          'contact_version', di.contact_version,
          'customer_note', di.customer_note
        ) AS payload,
        di.created_at,
        di.updated_at::text AS revision
      FROM public.d4u_invoice di
      WHERE di.business_env = $1 AND di.deleted_at IS NULL
        AND di.status = 'unpaid' AND di.invoice_email_enabled = true
        AND EXISTS (SELECT 1 FROM (VALUES ('customer'),('admin_copy')) AS channels(name)
          WHERE NOT EXISTS(SELECT 1 FROM d4u_content_record m WHERE starts_with(m.key,'invoice-mail:'||$1||':')
          AND m.payload->>'order_id'=di.id
          AND m.payload->>'customer_recipient'=di.recipient_email
          AND m.payload->>'channel'=channels.name AND m.deleted_at IS NULL))` : ''
  return `SELECT r.id,r.payload,coalesce(r.created_at,'epoch'::timestamptz) AS created_at,
      coalesce(r.updated_at,r.created_at,'epoch'::timestamptz)::text AS revision
      FROM d4u_content_record r WHERE starts_with(r.key,'invoice:') AND r.deleted_at IS NULL
      AND r.payload->>'invoice_email_enabled'='true'
      AND EXISTS (SELECT 1 FROM (VALUES ('customer'),('admin_copy')) AS channels(name)
        WHERE NOT EXISTS(SELECT 1 FROM d4u_content_record m WHERE starts_with(m.key,'invoice-mail:'||$1||':')
        AND m.payload->>'order_id'=r.payload->>'order_id'
        AND m.payload->>'customer_recipient'=r.payload->>'invoice_email_recipient'
        AND m.payload->>'channel'=channels.name AND m.deleted_at IS NULL))${d4uBranch}`
}

export async function reconcileInvoiceEmails(scope:any) {
  if (process.env.INVOICE_EMAIL_ENABLED!=='true') return
  const {invoiceOrder,invoiceView}=require('./invoices')
  const logger=scope.resolve('logger')
  const sourceSql = await invoiceEmailReconcileSourceSql(db())
  try {
    return await scanNotifications(db(),'invoice',sourceSql,[],async ({payload})=>{
      const isPg = payload.storage_backend === 'd4u_invoice' || isD4uInvoiceId(payload.order_id)
      if (!payload.order_id || !payload.display_id || (!isPg && !payload.payment_collection_id) ||
          !validInvoiceEmail(payload.invoice_email_recipient??'')) throw new Quarantine('INVALID_INVOICE')
      const order=await invoiceOrder(scope,payload)
      await enqueueInvoiceEmail(payload,invoiceView(payload,order,true))
    },logger)
  } finally {
    if(graphileInvoice()) await repairInvoiceJobs(db(),invoiceEmailSettings().environment!)
    else await drainInvoiceEmails(undefined,undefined,logger)
  }
}

export async function reconcileInvoiceEmailsWorker(pool:Pool,logger:{warn(message:string):void}=console) {
  if (process.env.INVOICE_EMAIL_ENABLED!=='true') return
  const sourceSql = await invoiceEmailReconcileSourceSql(pool)
  try {
    return await scanNotifications(pool,'invoice',sourceSql,[],async ({payload})=>{
      const isPg = payload.storage_backend === 'd4u_invoice' || isD4uInvoiceId(payload.order_id)
      if (!payload.order_id || !payload.display_id || (!isPg && !payload.payment_collection_id) ||
          !validInvoiceEmail(payload.invoice_email_recipient??'')) throw new Quarantine('INVALID_INVOICE')
      const view=await loadInvoiceEmailView(pool,payload)
      await enqueueInvoiceEmail(payload,view)
    },logger)
  } finally {
    if (graphileInvoice()) await repairInvoiceJobs(pool,invoiceEmailSettings().environment!)
    else await processInvoiceMail(pool,deliverInvoiceEmail,undefined,logger)
  }
}
