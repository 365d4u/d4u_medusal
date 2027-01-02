import { MedusaError } from '@medusajs/framework/utils'
import { database } from '../modules/payment-shared/security'
import { oceanPaidTimeSql } from '../modules/payment-shared/ocean-payment-time'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { hasUnifiedPayments } from '../modules/payment-shared/target'
import { hasD4uInvoiceTable, isD4uInvoiceRecord } from './invoice-pg'
import { invoiceOrder,invoiceRecord,invoiceView } from './invoices'

const db=()=>database(process.env.DATABASE_URL!)
export const INVOICE_TIMEZONE='Asia/Shanghai'
export function invoiceReportDate(value:unknown,now=new Date()){
 const date=value?String(value):new Intl.DateTimeFormat('en-CA',{timeZone:INVOICE_TIMEZONE,year:'numeric',month:'2-digit',day:'2-digit'}).format(now)
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)throw new MedusaError(MedusaError.Types.INVALID_DATA,'Choose a valid date.')
 return date
}
// A completed invoice contributes its fixed amount once, on the first capture
// that brings its accumulated captured amount up to that amount. Refunds are
// shown separately in detail; this is a gross paid-invoice total.
export const invoiceCaptureCTE=`WITH records AS (
 SELECT payload,created_at FROM d4u_content_record WHERE key LIKE 'invoice:%' AND deleted_at IS NULL
), invoice_payments AS (
 SELECT p.id,p.payment_collection_id,p.amount,p.captured_at,${oceanPaidTimeSql} AS callback_at
 FROM payment p LEFT JOIN d4u_content_record r ON r.key='ocean-receipt:'||p.payment_session_id AND r.deleted_at IS NULL
 WHERE p.deleted_at IS NULL AND p.payment_collection_id IN (SELECT payload->>'payment_collection_id' FROM records)
), capture_events AS (
 SELECT p.payment_collection_id,c.id,coalesce(CASE WHEN c.amount=p.amount THEN p.callback_at END,c.created_at) AS paid_at,
   c.amount,p.id AS payment_id,CASE WHEN c.amount=p.amount AND p.callback_at IS NOT NULL
     THEN 'receipt_received_at' ELSE 'capture_settled_at' END AS time_basis
 FROM capture c JOIN invoice_payments p ON p.id=c.payment_id WHERE c.deleted_at IS NULL
 UNION ALL
 SELECT p.payment_collection_id,p.id,coalesce(p.callback_at,p.captured_at),p.amount,p.id,
   CASE WHEN p.callback_at IS NOT NULL THEN 'receipt_received_at' ELSE 'payment_captured_at' END
 FROM invoice_payments p WHERE p.captured_at IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM capture c WHERE c.payment_id=p.id AND c.deleted_at IS NULL)
), cumulative AS (
 SELECT *,sum(amount) OVER(PARTITION BY payment_collection_id ORDER BY paid_at,id ROWS UNBOUNDED PRECEDING) AS running_amount FROM capture_events
)`
export const invoiceReportCTE=invoiceCaptureCTE+`, invoice_report AS (
 SELECT r.*,p.paid_at FROM records r LEFT JOIN LATERAL (
  SELECT min(c.paid_at) AS paid_at FROM cumulative c WHERE c.payment_collection_id=r.payload->>'payment_collection_id' AND c.running_amount >= (r.payload->>'amount')::numeric
 ) p ON true
)`
function buildInvoiceReportCTE(hasD4uInvoice: boolean, hasUnified = false) {
  const envLit = "'" + businessEnvironment().replace(/'/g, "''") + "'"
  const legacyDirectJoin = hasUnified
    ? ` LEFT JOIN LATERAL (
  SELECT coalesce(u.captured_at, u.settled_at) AS paid_at
    FROM d4u_payment_intent u
   WHERE u.business_env=${envLit} AND u.target_type='invoice' AND u.target_id=r.payload->>'order_id'
     AND u.status='settled' AND u.posting_session_id IS NULL
     AND u.amount_cents >= round((r.payload->>'amount')::numeric * 100)
   ORDER BY u.settled_at DESC NULLS LAST, u.created_at DESC LIMIT 1
 ) ds ON true`
    : ''
  const legacyPaidAt = hasUnified ? 'coalesce(p.paid_at, ds.paid_at)' : 'p.paid_at'
  const d4uUnion = hasD4uInvoice ? `
 UNION ALL
 SELECT jsonb_build_object(
   'storage_backend','d4u_invoice',
   'order_id',di.id,
   'display_id',di.display_id,
   'token',di.access_token,
   'amount',di.amount_cents / 100.0,
   'currency_code',di.currency_code,
   'created_by',di.created_by,
   'note',di.note,
   'customer_note',di.customer_note,
   'email',di.recipient_email,
   'contact_version',di.contact_version,
   'target_order_id',di.target_order_id,
   'created_at',di.created_at
 ) AS payload, di.created_at, di.paid_at
 FROM public.d4u_invoice di
 WHERE di.business_env=${envLit} AND di.deleted_at IS NULL` : ''
  if (!hasD4uInvoice && !hasUnified) return invoiceReportCTE
  return invoiceCaptureCTE + `, invoice_report AS (
 SELECT r.payload, r.created_at, ${legacyPaidAt} AS paid_at FROM records r LEFT JOIN LATERAL (
  SELECT min(c.paid_at) AS paid_at FROM cumulative c WHERE c.payment_collection_id=r.payload->>'payment_collection_id' AND c.running_amount >= (r.payload->>'amount')::numeric
 ) p ON true${legacyDirectJoin}${d4uUnion}
)`
}

export async function listInvoiceReport(_scope:any,query:any){
 const date=invoiceReportDate(query.date),limit=Math.min(100,Math.max(1,Math.trunc(Number(query.limit)||20))),offset=Math.max(0,Math.trunc(Number(query.offset)||0)),search=String(query.search||'').replace(/^#/,''),paidOnly=query.paid_only==='true'
 const params=[search,paidOnly,date,INVOICE_TIMEZONE]
 const where=`($1='' OR payload->>'order_id'=$1 OR payload->>'display_id'=$1) AND (NOT $2::boolean OR (paid_at AT TIME ZONE $4)::date=$3::date)`
 const [hasD4u, hasUnified] = await Promise.all([hasD4uInvoiceTable(db()), hasUnifiedPayments(db())])
 const cte = buildInvoiceReportCTE(hasD4u, hasUnified)
 const [page,totals]=await Promise.all([
  db().query(cte+` SELECT payload,paid_at FROM invoice_report WHERE ${where} ORDER BY created_at DESC,payload->>'display_id' DESC LIMIT $5 OFFSET $6`,[...params,limit,offset]),
  db().query(cte+` SELECT (SELECT count(*) FROM invoice_report WHERE ${where}) AS count,
   count(*) FILTER(WHERE (paid_at AT TIME ZONE $4)::date=$3::date) AS paid_count,
   COALESCE(sum((payload->>'amount')::numeric) FILTER(WHERE (paid_at AT TIME ZONE $4)::date=$3::date),0) AS total FROM invoice_report`,params)
 ])
 const invoices=await Promise.all(page.rows.map(async r=>{
  const rec = r.payload?.storage_backend==='d4u_invoice' ? await invoiceRecord(String(r.payload.display_id)) : r.payload
  return {...invoiceView(rec,await invoiceOrder(null,rec),true),paid_at:r.paid_at}
 }))
 return {invoices,count:Number(totals.rows[0].count),limit,offset,summary:{date,time_zone:INVOICE_TIMEZONE,currency_code:'usd',paid_count:Number(totals.rows[0].paid_count),total:Number(totals.rows[0].total)}}
}
const pick=(value:any,keys:string[])=>Object.fromEntries(keys.filter(k=>value?.[k]!==undefined&&value?.[k]!==null).map(k=>[k,value[k]]))
const address=(a:any)=>a?pick(a,['first_name','last_name','company','address_1','address_2','city','province','postal_code','country_code','phone']):null
const safeText=(value:any)=>typeof value==='string'?value.slice(0,500).replace(/(?:\d[ -]?){13,19}/g,'[redacted]'):typeof value==='number'?value:null
export function paymentDetails(payment:any,receipt:any=null){
 const data=payment.data||{},binding=data.binding||{}
 return {...pick(payment,['id','provider_id','amount','currency_code','status','created_at','authorized_at','captured_at','canceled_at','deleted_at','payment_session_id']),
  transaction_id:data.capture_id||data.ocean_payment_id||receipt?.payment_id||null,
  provider_order_id:payment.provider_id==='pp_paypal_paypal'?binding.order_id:null,
  refund_id:data.last_refund_id||null,
  receipt:receipt?{...pick(receipt,['payment_id','order_number','order_currency','order_amount','payment_status','payment_authType']),details:safeText(receipt.payment_details),risk:safeText(receipt.payment_risk),card_last_four:String(receipt.card_number||'').replace(/\D/g,'').slice(-4)||null}:null}
}
export async function invoiceHistory(number:string,before?:unknown,compact=false){
 if(before!==undefined&&!/^\d+$/.test(String(before)))throw new MedusaError(MedusaError.Types.INVALID_DATA,'Invalid history cursor.')
 // The optional operations audit sink is provisioned separately from Medusa.
 const {rows:[audit]}=await db().query(`SELECT to_regclass('d4u_invoice_audit') IS NOT NULL
   AND to_regprocedure('d4u_invoice_actor_name(text)') IS NOT NULL AS ready`)
 if (!audit.ready) return {events:[],next_cursor:null}
 const {rows}=await db().query(`SELECT a.*,COALESCE(a.actor_name_snapshot,d4u_invoice_actor_name(a.actor)) AS actor_name FROM d4u_invoice_audit a
 WHERE a.invoice_number=$1 AND a.operation<>'BASELINE'
 AND ($2::bigint IS NULL OR (a.occurred_at,a.id)<(SELECT occurred_at,id FROM d4u_invoice_audit WHERE id=$2::bigint AND invoice_number=$1))
 AND (NOT $3::boolean OR (
  NOT (a.source IN ('invoice_email','payment_notification') AND COALESCE(a.after_value->>'state','') IN ('pending','sending'))
  AND NOT (a.source='payment_collection' AND a.operation='UPDATE'
   AND a.before_value->>'completed_at' IS NOT NULL AND a.after_value->>'completed_at' IS NOT NULL
   AND (a.before_value - 'completed_at') = (a.after_value - 'completed_at'))
 ))
 ORDER BY a.occurred_at DESC,a.id DESC LIMIT 51`,[number,before||null,compact])
 return {events:rows.slice(0,50),next_cursor:rows.length>50?rows[49].id:null}
}
export function invoiceNotifications(orderId:string){
 return db().query(`SELECT CASE WHEN key LIKE 'invoice-mail:%' THEN 'Invoice email' WHEN payload->>'channel'='afterpay_approved_email' THEN 'Afterpay approved - internal'
    WHEN payload->>'channel'='afterpay_failed_email' THEN 'Afterpay failed - internal' WHEN payload->>'channel'='klarna_approved_email' THEN 'Klarna approved - internal'
    WHEN payload->>'channel'='klarna_failed_email' THEN 'Klarna failed - internal'
    WHEN payload->>'channel'='customer_installment_failed' THEN 'Installment retry - customer'
    WHEN payload->>'channel'='on_hold_email' THEN 'Payment on hold - internal' WHEN payload->>'channel'='customer_email' THEN 'Customer payment confirmation' ELSE 'Payment notification' END AS type,payload->>'channel' AS channel,COALESCE(payload->>'recipient',payload->>'email') AS recipient,payload->>'state' AS state,payload->>'sent_at' AS sent_at,payload->>'attempts' AS attempts,payload->>'last_error' AS last_error FROM d4u_content_record WHERE (key LIKE 'paid-notification:%' OR key LIKE 'invoice-mail:%') AND payload->>'order_id'=$1 AND deleted_at IS NULL ORDER BY created_at DESC`,[orderId])
}
export async function invoiceStaffDetail(_scope:any,number:string,compactHistory=false){
 const record=await invoiceRecord(number),order=await invoiceOrder(null,record)
 if (isD4uInvoiceRecord(record)) {
  const [intents, notifications, history, names] = await Promise.all([
   (await hasUnifiedPayments(db()))
    ? db().query(
        `SELECT id, provider_id, (amount_cents / 100.0) AS amount, currency_code, status,
                created_at, authorized_at, captured_at, intent_no AS payment_session_id,
                jsonb_build_object(
                  'capture_id', CASE WHEN channel='paypal' THEN provider_payment_id END,
                  'ocean_payment_id', CASE WHEN channel<>'paypal' THEN provider_payment_id END,
                  'binding', CASE WHEN channel='paypal' THEN jsonb_build_object('order_id', provider_session_id) END
                ) AS data
           FROM d4u_payment_intent
          WHERE business_env=$1 AND target_type='invoice' AND target_id=$2
          ORDER BY created_at DESC`,
        [businessEnvironment(), record.payment_target_id],
      )
    : Promise.resolve({ rows: [] as any[] }),
   invoiceNotifications(record.id),
   invoiceHistory(number, undefined, compactHistory),
   db().query("SELECT to_regprocedure('d4u_invoice_actor_name(text)') IS NOT NULL AS ready"),
  ])
  const creator = names.rows[0]?.ready
    ? await db().query('SELECT d4u_invoice_actor_name($1) AS first_name', [record.created_by])
    : { rows: [] }
  const payments = (order.payment_collections?.[0]?.payments ?? []).map((p: any) => ({
   ...paymentDetails(p, null),
   captures: p.captures ?? [],
  }))
  const refunds = record.refunds.map(r => ({
   id: r.id,
   amount: Number(r.amount_cents) / 100,
   created_at: r.refunded_at,
   note: r.reason,
   payment_id: record.paid_intent_id ?? record.id,
  }))
  return {
   invoice: {
    ...invoiceView(record, order, true),
    shipping_address: address(order.shipping_address),
    billing_address: address(order.billing_address),
    paid_at: record.paid_at,
    creator_name: creator.rows[0]?.first_name || record.created_by,
    order_status: order.status,
   },
   payments,
   attempts: intents.rows.map(p => paymentDetails(p, null)),
   captured_amount: record.captured_cents / 100,
   refunded_amount: record.refunded_cents / 100,
   refunds,
   notifications: notifications.rows,
   history,
   time_zone: INVOICE_TIMEZONE,
  }
 }
 const hasUnified = await hasUnifiedPayments(db())
 const [sessions,payments,receipts,refunds,notifications,history,paid,captures]=await Promise.all([
  db().query('SELECT * FROM payment_session WHERE payment_collection_id=$1 ORDER BY created_at DESC',[record.payment_collection_id]),
  db().query('SELECT * FROM payment WHERE payment_collection_id=$1 ORDER BY created_at DESC',[record.payment_collection_id]),
  db().query(`SELECT s.id AS session_id,r.payload FROM d4u_content_record r JOIN payment_session s ON r.key='ocean-receipt:'||s.id WHERE s.payment_collection_id=$1 AND r.deleted_at IS NULL`,[record.payment_collection_id]),
  db().query('SELECT r.id,r.amount,r.created_at,r.note,r.payment_id FROM refund r JOIN payment p ON p.id=r.payment_id WHERE p.payment_collection_id=$1 AND r.deleted_at IS NULL ORDER BY r.created_at DESC',[record.payment_collection_id]),
  invoiceNotifications(record.order_id),
  invoiceHistory(number,undefined,compactHistory),db().query(buildInvoiceReportCTE(false, hasUnified)+' SELECT paid_at FROM invoice_report WHERE payload->>\'display_id\'=$1',[number]),
  db().query('SELECT c.id,c.payment_id,c.amount,c.created_at FROM capture c JOIN payment p ON p.id=c.payment_id WHERE p.payment_collection_id=$1 AND c.deleted_at IS NULL ORDER BY c.created_at',[record.payment_collection_id])
 ])
 const receiptMap=new Map(receipts.rows.map(r=>[r.session_id,r.payload]))
 const attempts=sessions.rows.map(p=>paymentDetails(p,receiptMap.get(p.id)))
 const unified=order.invoice_protection?.attempt
 if (unified && !unified.posting_session_id) attempts.unshift(paymentDetails(unified))
 const {rows:[names]}=await db().query("SELECT to_regprocedure('d4u_invoice_actor_name(text)') IS NOT NULL AS ready")
 const creator=names.ready ? await db().query('SELECT d4u_invoice_actor_name($1) AS first_name',[record.created_by]) : {rows:[]}
 const detailPayments = payments.rows.length
  ? payments.rows.map(p=>({...paymentDetails(p,receiptMap.get(p.payment_session_id||p.data?.binding?.session_id)),captures:captures.rows.filter(c=>c.payment_id===p.id)}))
  : order.direct_settled_intent
    ? (order.payment_collections||[]).flatMap((c:any)=>c.payments||[]).map((p:any)=>({...paymentDetails(p,null),captures:p.captures??[]}))
    : []
 return {invoice:{...invoiceView(record,order,true),shipping_address:address(order.shipping_address),billing_address:address(order.billing_address),paid_at:paid.rows[0]?.paid_at||order.direct_settled_intent?.paid_at||null,creator_name:creator.rows[0]?.first_name||record.created_by,order_status:order.status},
  payments:detailPayments,
  attempts,
  captured_amount:(order.payment_collections||[]).reduce((n:number,p:any)=>n+Number(p.captured_amount||0),0),
  refunded_amount:refunds.rows.reduce((n:number,r:any)=>n+Number(r.amount),0),refunds:refunds.rows,notifications:notifications.rows,history,time_zone:INVOICE_TIMEZONE}
}
