import { legacyPaymentStatus } from './woo-payment-status'
import { paymentAlert } from './payment-alerts'
import type { TrackingClient } from '../modules/tracking/service'
import { blockedByUnified, hasUnifiedPayments, invoiceKey, lockTarget, withLegacyClaim } from '../modules/payment-shared/target'
import { capturedSessions, freezePaymentContact, invoiceReceiptView } from '../modules/payment-shared/payment-contact'
import { recordCheckoutSmsConsentAudit } from '../modules/payment-shared/order-notification-consent'
import { buildOrderNotificationConsentRecord, parseAndNormalizePaymentPhone } from '../shared/contracts'
import { accountDatabase } from '../modules/customer-account/database'
import { installmentItems, installmentProvider, plans } from '../modules/oceanpayment/installments'
import { cancelOceanCheckout, retiredOcean } from '../modules/oceanpayment/cancel-checkout'
import { readStorefrontPayPalEvidence } from '../modules/paypal/service'
import { PayPalAuthenticationError, PayPalOrderRequestError, PayPalRequestError } from '../modules/paypal/client'
import type { PoolClient } from 'pg'
import type { Connection } from '../modules/customization/store'
import { websiteTransaction } from '../worker/enqueue'
import { requireOrdinary } from './native-order-boundary'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { oceanFinality } from '../modules/payment-shared/ocean-finality'
import {checkoutPaymentSettings,assertMethodEnabled} from './store-management'
import { createHmac, createHash, randomBytes, randomUUID } from "node:crypto"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { createOrderWorkflow, createOrderPaymentCollectionWorkflow, capturePaymentWorkflow } from "@medusajs/medusa/core-flows"
import { database, decimal, equal, sha256, seal } from "../modules/payment-shared/security"
import { legacyInstallments } from "./payment-policy"
import { parseInvoiceNote, validInvoiceEmail } from './invoice-note'
import { enqueueInvoiceEmail } from './invoice-email'
import { isUnifiedInvoiceToken, parseUnifiedInvoiceDisplayId, UNIFIED_INVOICE_TOKEN_PREFIX } from '../shared/contracts'
import { invoiceEvidence, invoiceProtection } from './invoice-payment-protection'
import { requireMutableInvoice } from './invoice-mutations'
import { canPayInvoice, currentInvoiceSession, invoiceAttemptFailed, invoiceAttemptKey, invoicePaymentState, installmentReturnSession } from './invoice-payment-status'
import {
  attachLegacyDirectSettlement,
  buildD4uInvoiceOrderSnapshot,
  centsToMajorNumber,
  createD4uInvoicePg,
  findD4uInvoiceByDisplayId,
  findD4uInvoiceById,
  findD4uInvoiceByRequestKey,
  hasLegacyOrderPgTables,
  InvoicePgError,
  isD4uInvoiceId,
  isD4uInvoiceRecord,
  loadLegacyInvoiceOrderSnapshotPg,
  parseMajorToCents,
  resolveInvoiceWriteChannel,
  shouldWriteD4uInvoice,
  updateD4uInvoiceContactPg,
  type D4uInvoiceWriteChannel,
} from './invoice-pg'

export { currentInvoiceSession } from './invoice-payment-status'

const invalid=(message:string)=>new MedusaError(MedusaError.Types.INVALID_DATA,message)
const db=()=>database(process.env.DATABASE_URL!)
export function validateInvoice(input:any){
  if(!input||!Array.isArray(input.items)||!input.items.length||input.items.length>30)throw invalid("Add between 1 and 30 invoice items.")
  if(input.currency_code&&input.currency_code!=="usd")throw invalid("This store invoices in USD.")
  let totalCents = 0n
  const items=input.items.map((item:any)=>{
    if(!item||typeof item!=="object")throw invalid("Each item needs a title, positive price and whole quantity.")
    const title=String(item.title||"").trim(),quantity=Number(item.quantity)
    let unitPriceCents:number
    try{unitPriceCents=parseMajorToCents(item.unit_price)}catch{throw invalid("Enter a valid price with at most two decimal places.")}
    if(!title||title.length>200||!Number.isInteger(quantity)||quantity<1||quantity>1000||unitPriceCents<=0)throw invalid("Each item needs a title, positive price and whole quantity.")
    const thumbnail=String(item.thumbnail||"").trim()
    if(thumbnail&&!/^https:\/\/[^\s]+$/.test(thumbnail))throw invalid("Image URLs must use HTTPS.")
    totalCents += BigInt(unitPriceCents) * BigInt(quantity)
    return {title,quantity,unit_price:centsToMajorNumber(unitPriceCents),requires_shipping:false,...(thumbnail?{thumbnail}:{}),metadata:{invoice_item:true}}
  })
  if(totalCents<1n||totalCents>100000000n)throw invalid("Invoice total must not exceed USD 1,000,000.")
  const {email,note}=validateInvoiceContact(input)
  const target=input.target_order_id
  if (target!=null && (typeof target!=='string' || (target.trim() && !/^[a-zA-Z0-9_-]{1,128}$/.test(target.trim()))))
    throw invalid('Invalid target order.')
  return {items,email,note,amount:centsToMajorNumber(totalCents),currency_code:"usd",...(target?.trim()?{target_order_id:target.trim() as string}:{})}
}
export function validateInvoiceContact(input:any){
 const email=String(input?.email||'').trim().toLowerCase(),note=parseInvoiceNote(input?.note)
 if(email&&!validInvoiceEmail(email))throw invalid('Enter a valid customer email, or leave it empty.')
 if(note.length>2000)throw invalid('Notes must be 2,000 characters or fewer.')
 return {email,note}
}
// A stable, prefixed 10-character URL token derived from the existing invoice secret.
// Existing invoices need no data rewrite and their previously shared URLs remain valid.
export function invoiceShortKey(token:string){
  const digest=createHash("sha256").update(token).digest("hex")
  return "mo_"+(BigInt("0x"+digest)%(36n**7n)).toString(36).padStart(7,"0")
}
type InvoiceLink = { display_id: number | string; token: string }
const invalidLink = () => new MedusaError(MedusaError.Types.NOT_FOUND, 'Invoice not found or payment link is invalid.')
export function invoiceUnifiedToken(record: InvoiceLink) {
  if (!/^[1-9]\d*$/.test(String(record.display_id)) || !Number.isSafeInteger(Number(record.display_id)) ||
      !/^[a-f0-9]{64}$/.test(record.token)) throw invalidLink()
  const digest = createHash('sha256').update('unified-pay-v1:' + record.token).digest().subarray(0, 18)
  return UNIFIED_INVOICE_TOKEN_PREFIX + BigInt(record.display_id).toString(36) + '.' + digest.toString('base64url')
}
// The return capability expires in two hours. Never exchange it for the
// permanent share URL, including on subsequent payment attempts.
export function invoiceReturnToken(record:InvoiceLink,expires=Math.floor(Date.now()/1000)+7200) {
  const body=BigInt(record.display_id).toString(36)+'.'+expires
  const signature=createHmac('sha256',record.token).update('invoice-return:v1:'+body).digest('base64url').slice(0,24)
  return 'irt_'+body+'.'+signature
}
export function invoicePaymentLock(record:any) {
  if (isD4uInvoiceRecord(record)) return 'd4u-invoice:'+record.id
  return record.created_by==='api:woo-bill' ? 'woo-bill:'+record.display_id : 'invoice-payment:'+record.payment_collection_id
}
export function invoicePayPath(record: InvoiceLink) { return '/pay/' + invoiceUnifiedToken(record) }
// Stable Woo-style share alias. Use a separate namespace from all previously issued keys.
const wooAlphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
export function invoiceCompatKey(token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) throw invalidLink()
  let n = BigInt('0x' + createHash('sha256').update('woocommerce-payit-v2:' + token).digest('hex'))
  let suffix = ''
  for (let i = 0; i < 13; i++) {
    suffix += wooAlphabet[Number(n % 62n)]
    n /= 62n
  }
  return 'wc_order_' + suffix
}
export function invoiceSharePath(record: InvoiceLink) {
  if (!/^[1-9]\d*$/.test(String(record.display_id)) || !Number.isSafeInteger(Number(record.display_id))) throw invalidLink()
  return '/payit/' + record.display_id + '/' + invoiceCompatKey(record.token)
}
export function validInvoiceKey(record:any,key:string){
  if(isUnifiedInvoiceToken(key) && key.startsWith('irt_')){
    const expires=Number(key.split('.')[1])
    return expires>Date.now()/1000 && equal(invoiceReturnToken(record,expires),key)
  }
  if(isUnifiedInvoiceToken(key))return equal(invoiceUnifiedToken(record),key)
  if(/^wc_order_[A-Za-z0-9]{13}$/.test(key))return equal(invoiceCompatKey(record.token),key)
  if(/^wc_order_[a-f0-9]{32}$/.test(key))return equal('wc_order_'+createHash('sha256').update('woocommerce:'+record.token).digest('hex').slice(0,32),key)
  return /^mo_[a-z0-9]{7}$/.test(key)?equal(invoiceShortKey(record.token),key):/^[a-f0-9]{64}$/.test(key)&&equal(record.token,key)
}
export async function invoiceRecord(number:string,key?:string){
  if(!/^\d+$/.test(number))throw new MedusaError(MedusaError.Types.NOT_FOUND,"Invoice not found.")
  const conn=db()
  const [pgRow, legacyRes] = await Promise.all([
    findD4uInvoiceByDisplayId(conn, number),
    conn.query("SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL",["invoice:"+number]),
  ])
  const legacyRow = legacyRes.rows[0]?.payload
  if (pgRow && legacyRow) {
    throw new MedusaError(MedusaError.Types.CONFLICT, 'Invoice display_id conflict across storage backends.')
  }
  const row = pgRow ?? legacyRow
  if(!row||(key!==undefined&&(String(row.display_id)!==number||!validInvoiceKey(row,key))))throw invalidLink()
  return row
}
export async function invoiceRecordByToken(token: string) {
  const id = parseUnifiedInvoiceDisplayId(token)
  if (id === null) throw invalidLink()
  return invoiceRecord(String(id), token)
}
export async function invoiceOrderSnapshot(scope:any,record:any,connection:Connection){
  if (isD4uInvoiceRecord(record) || isD4uInvoiceId(record?.order_id)) {
    const fresh = await findD4uInvoiceById(connection, record.order_id ?? record.id)
    if (!fresh) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Invoice order not found.")
    return buildD4uInvoiceOrderSnapshot(connection, fresh, { includeProtection: false })
  }
  const usePurePg = !scope?.resolve || await hasLegacyOrderPgTables(connection)
  let order: any
  if (usePurePg) {
    order = await loadLegacyInvoiceOrderSnapshotPg(connection, record.order_id)
  } else {
    const {data:[graphOrder]}=await scope.resolve("query").graph({entity:"order",filters:{id:record.order_id},fields:["id","display_id","status","created_at","customer_id","email","currency_code","total","metadata","items.*","items.tax_lines.*","items.adjustments.*","shipping_methods.*","shipping_methods.tax_lines.*","shipping_methods.adjustments.*","credit_lines.*","transactions.*","summary.*","shipping_address.*","billing_address.*","payment_collections.*","payment_collections.payment_sessions.*","payment_collections.payments.*","payment_collections.payments.captures.*"]})
    order = graphOrder
  }
  const collection=record.payment_collection_id && order?.payment_collections?.find((entry:any)=>entry.id===record.payment_collection_id)
  if(!order || order.id!==record.order_id || (record.payment_collection_id && !collection))
    throw new MedusaError(MedusaError.Types.NOT_FOUND,"Invoice order not found.")
  // Other read models use this graph helper with only an order_id.
  if(record.payment_collection_id || record.display_id)await requireOrdinary(connection,[record.order_id])
  // Re-read legacy state inside the payment lock. A link lookup may have
  // raced an old settlement or authorization while waiting for that lock.
  if (record.created_by==='api:woo-bill') {
    const {rows:[legacy]}=await connection.query(`SELECT payload FROM d4u_content_record
      WHERE key=$1 AND deleted_at IS NULL`,['order:'+record.display_id])
    order.legacy_status=legacy ? legacyPaymentStatus(legacy.payload) : 'on_hold'
  }
  const keys=(collection?.payment_sessions??[]).map(invoiceAttemptKey).filter(Boolean)
  if(collection){
    order.invoice_receipts={}
    if(keys.length){
      const {rows:[table]}=await connection.query("SELECT to_regclass('d4u_content_record') IS NOT NULL AS ready")
      if(table.ready){
        const {rows}=await connection.query('SELECT key,payload FROM d4u_content_record WHERE key=ANY($1::text[]) AND deleted_at IS NULL',[keys])
        order.invoice_receipts=Object.fromEntries(rows.map(row=>[row.key,row.payload]))
      }
    }
  }
  await attachLegacyDirectSettlement(connection, order, record)
  return order
}
export async function invoiceOrder(scope:any,record:any){
  if (isD4uInvoiceRecord(record) || isD4uInvoiceId(record?.order_id)) {
    const conn = db()
    const fresh = await findD4uInvoiceById(conn, record.order_id ?? record.id)
    if (!fresh) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Invoice order not found.")
    const settings = await checkoutPaymentSettings()
    return buildD4uInvoiceOrderSnapshot(conn, fresh, { includeProtection: true, paymentSettings: settings })
  }
  const order=await invoiceOrderSnapshot(scope,record,db())
  order.payment_settings=await checkoutPaymentSettings()
  if (!record.payment_collection_id) return order
  // Only public/staff views include the headless attempt. The adapter checks
  // native settlement independently, including when posting its own debit.
  order.invoice_protection=await invoiceProtection(db(),record.order_id)
  return invoiceReceiptView(db(),order)
}
export function invoiceStatus(record:any,order:any){
  return invoicePaymentState(record,order).status
}
export function invoiceView(record:any,order:any,admin=false){
  const view:any={id:record.order_id,display_id:record.display_id,created_at:record.created_at,amount:record.amount,currency_code:record.currency_code,...invoicePaymentState(record,order),email:order.email||"",items:order.items.map((i:any)=>({title:i.title,quantity:i.quantity,unit_price:i.unit_price,thumbnail:i.thumbnail})),shipping_address:order.shipping_address,billing_address:order.billing_address}
  view.payment_choice=invoicePaymentChoice(record,order)
  if (view.status==='failed') view.safe_to_retry=true
  view.ocean_allowed=true
  view.payment_methods=order.payment_settings?.methods
  view.payment_config={ocean_sandbox:order.payment_settings?.ocean_sandbox,applepay_enabled:order.payment_settings?.applepay_enabled,
    applepay_hosted:order.payment_settings?.applepay_hosted,...(legacyInstallments(record)&&{legacy_installments:true})}
  view.payment_path=invoicePayPath(record)
  view.customer_note=record.customer_note||''
  if(admin)Object.assign(view,{target_order_id:record.target_order_id??null,payment_url:(process.env.STOREFRONT_URL||'').replace(/\/+$/,'')+invoiceSharePath(record),note:record.note,invoice_email:record.email||'',contact_version:Number(record.contact_version||0),created_by:record.created_by,no_ocean_limit:order.metadata?.no_ocean_limit===true})
  return view
}
export async function createInvoice(scope:any,input:any,actor:string,requestId:string,options:{
  metadata?:Record<string,any>
  suppressEmail?:boolean
  legacy?:InvoiceLink
  writeChannel?:D4uInvoiceWriteChannel
  forceLegacy?:boolean
  ownerCustomerId?:string|null
  onRecordTx?:(tx:PoolClient,info:{orderId:string;displayId:string;replayed:boolean})=>Promise<void>
  onEmailTx?:(tx:PoolClient,info:{orderId:string;displayId:string})=>Promise<void>
  onEmailResult?:(result:{queued:boolean;error?:unknown})=>void
}={}){
  const validated=validateInvoice(input)
  const legacy=options.legacy
  if(legacy && (actor!=='api:woo-bill'||!/^1\d{5}$/.test(String(legacy.display_id))||!/^([a-f0-9]{64})$/.test(legacy.token)))
    throw invalid('Invalid migrated invoice.')
  if(!/^[a-f0-9-]{36}$/.test(requestId))throw invalid("A valid request ID is required.")
  const requestKey=sha256(actor+":"+requestId),fingerprint=sha256(JSON.stringify(options.metadata?{...validated,source_metadata:options.metadata}:validated))
  const channel = resolveInvoiceWriteChannel(actor, {
    writeChannel: options.writeChannel,
    legacy,
    metadata: options.metadata,
  })
  const queueCreatedEmail = async (saved: any, view: any, orderId: string, displayId: string) => {
    try {
      const queued = await enqueueInvoiceEmail(saved, view, undefined, options.onEmailTx
        ? { onTx: tx => options.onEmailTx!(tx, { orderId, displayId }) }
        : undefined)
      options.onEmailResult?.({ queued: Boolean(queued) })
    } catch (error) {
      options.onEmailResult?.({ queued: false, error })
      scope?.resolve?.('logger')?.warn?.('Invoice email queue will be reconciled')
    }
  }
  const executeCreate = async () => {
    if (!options.forceLegacy && shouldWriteD4uInvoice(channel)) {
      let created: Awaited<ReturnType<typeof createD4uInvoicePg>>
      try {
        created = await accountDatabase(db()).run(w => w.transaction(tx => createD4uInvoicePg(tx, {
          items: validated.items,
          currency_code: validated.currency_code,
          email: validated.email,
          note: validated.note,
          target_order_id: validated.target_order_id ?? null,
          owner_customer_id: options.ownerCustomerId ?? null,
          actor,
          requestKey,
          requestFingerprint: fingerprint,
          writeChannel: channel,
          metadata: options.metadata,
          suppressEmail: options.suppressEmail,
          legacy,
          onRecordTx: options.onRecordTx
            ? (txConn, info) => options.onRecordTx!(txConn as unknown as PoolClient, info)
            : undefined,
        })))
      } catch (error) {
        if (error instanceof InvoicePgError) {
          if (error.httpStatus === 404) throw new MedusaError(MedusaError.Types.NOT_FOUND, error.message, error.code)
          if (error.httpStatus === 400) throw invalid(error.message)
          throw new MedusaError(MedusaError.Types.CONFLICT, error.message, error.code)
        }
        throw error
      }
      if (!created.incompleteLegacy) {
        if (created.legacyOrderId && created.legacyDisplayId) {
          const saved = await invoiceRecord(created.legacyDisplayId)
          const view = invoiceView(saved, await invoiceOrder(scope, saved), true)
          await queueCreatedEmail(saved, view, created.legacyOrderId, created.legacyDisplayId)
          return view
        }
        const saved = created.record!
        const view = invoiceView(saved, await invoiceOrder(scope, saved), true)
        await queueCreatedEmail(saved, view, saved.id, String(saved.display_id))
        return view
      }
      // Incomplete legacy order detected (native "order" committed, payment_collection or
      // invoice:<no> missing). Fall through inside the same shared lock to finish the
      // legacy invoice idempotently by original order.id before writing success audit.
    }

    // Reverse cross-table idempotency guard: if a previous attempt created a d4u_invoice
    // before the write switch was turned off (or forced legacy), replay it idempotently
    // instead of double-creating a legacy order.
    const existingPg = await findD4uInvoiceByRequestKey(db(), requestKey)
    if (existingPg) {
      if (existingPg.request_fingerprint !== fingerprint) {
        throw invalid("This request ID was already used for a different invoice.")
      }
      if (options.onRecordTx) {
        await websiteTransaction(db(), async tx => {
          await options.onRecordTx!(tx, {
            orderId: existingPg.id,
            displayId: String(existingPg.display_id),
            replayed: true,
          })
        })
      }
      const view = invoiceView(existingPg, await invoiceOrder(scope, existingPg), true)
      await queueCreatedEmail(existingPg, view, existingPg.id, String(existingPg.display_id))
      return view
    }
    const existing=(await db().query(`SELECT id,metadata FROM "order" WHERE metadata->>'invoice_request_key'=$1 AND deleted_at IS NULL`,[requestKey])).rows[0]
    if(existing&&existing.metadata.invoice_fingerprint!==fingerprint)throw invalid("This request ID was already used for a different invoice.")
    if(!existing && validated.target_order_id && !(await db().query(`SELECT 1 FROM d4u_order WHERE id=$1
      AND deleted_at IS NULL AND NOT is_test AND status NOT IN ('cancelled','canceled','review','hold')
      AND currency_code='usd' AND minor_digits=2 AND customer_no IS NOT NULL
      AND detail_json#>>'{classification,pending}' IS DISTINCT FROM 'true'`,[validated.target_order_id])).rows.length)
      throw invalid('Invalid or cancelled target order.')
    const config=(await db().query("SELECT payload FROM d4u_content_record WHERE key='store' AND deleted_at IS NULL")).rows[0].payload
    let orderId=existing?.id
    if(!orderId){const {result}=await createOrderWorkflow(scope).run({input:{...(legacy?{display_id:Number(legacy.display_id)}:{}),region_id:config.region_id,sales_channel_id:config.sales_channel_id,currency_code:"usd",status:"pending",...(validated.email?{email:validated.email}:{}),items:validated.items,metadata:{...options.metadata,...(validated.target_order_id?{target_order_id:validated.target_order_id}:{}),is_invoice:true,invoice_request_key:requestKey,invoice_fingerprint:fingerprint,invoice_created_by:actor}}});orderId=result.id}
    await requireOrdinary(db(),[orderId])
    const order=await invoiceOrder(scope,{order_id:orderId})
    if(legacy && (String(order.display_id)!==String(legacy.display_id)||decimal(order.total)!==decimal(validated.amount)))
      throw invalid('Migrated invoice total or number mismatch.')
    let collection=order.payment_collections?.[0]
    if(!collection){const {result}=await createOrderPaymentCollectionWorkflow(scope).run({input:{order_id:orderId,amount:validated.amount}});collection=result[0]}
    const record={order_id:orderId,target_order_id:validated.target_order_id??null,owner_id:order.customer_id??null,display_id:order.display_id,token:randomBytes(32).toString("hex"),payment_collection_id:collection.id,amount:validated.amount,currency_code:"usd",created_by:actor,note:validated.note,customer_note:validated.note,email:validated.email,invoice_email_recipient:validated.email,invoice_email_enabled:!options.suppressEmail&&process.env.INVOICE_EMAIL_ENABLED==='true',items:validated.items.map(({title,quantity,unit_price}:any)=>({title,quantity,unit_price})),created_at:new Date().toISOString()}
    if(legacy)record.token=legacy.token
    if(options.onRecordTx){
      await websiteTransaction(db(),async tx=>{
        const inserted=await tx.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING RETURNING key`,["invoice_"+randomUUID(),"invoice:"+order.display_id,JSON.stringify(record)])
        await options.onRecordTx!(tx,{orderId,displayId:String(order.display_id),replayed:!!existing && inserted.rows.length===0})
      })
    }else{
      await db().query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,["invoice_"+randomUUID(),"invoice:"+order.display_id,JSON.stringify(record)])
    }
    const saved=await invoiceRecord(String(order.display_id)),view=invoiceView(saved,await invoiceOrder(scope,record),true)
    // Creation succeeds even if the outbox is temporarily unavailable; the
    // scheduled reconciler retries only explicitly opted-in new records.
    await queueCreatedEmail(saved, view, orderId, String(order.display_id))
    return view
  }
  if (scope?.resolve) {
    return scope.resolve(Modules.LOCKING).execute("invoice-create:"+requestKey,executeCreate,{timeout:30})
  }
  return executeCreate()
}
export async function updateInvoiceContact(scope:any,record:any,input:any,actor:string){
 const {email,note}=validateInvoiceContact(input)
 if (isD4uInvoiceRecord(record)) {
   let updated: any
   try {
     updated = await accountDatabase(db()).run(w => w.transaction(tx =>
       updateD4uInvoiceContactPg(tx, record, { email, note, contact_version: Number(input?.contact_version) }, actor)
     ))
   } catch (error) {
     if (error instanceof InvoicePgError) {
       if (error.httpStatus === 404) throw new MedusaError(MedusaError.Types.NOT_FOUND, error.message, error.code)
       if (error.httpStatus === 400) throw invalid(error.message)
       throw new MedusaError(MedusaError.Types.CONFLICT, error.message, error.code)
     }
     throw error
   }
   const view = invoiceView(updated, await invoiceOrder(scope, updated), true)
   try { await enqueueInvoiceEmail(updated, view) } catch { scope?.resolve?.('logger')?.warn?.('Invoice email queue will be reconciled') }
   return { invoice: view }
 }
 return invoiceStaffWrite(scope,record,async record=>{
  const order=await invoiceOrder(scope,record)
  requireMutableInvoice(invoiceStatus(record,order))
  if(input.contact_version!==Number(record.contact_version||0))throw invalid('Invoice details changed in another page. Refresh before saving.')
  const next={...record,email,note,customer_note:note,invoice_email_recipient:email,invoice_email_enabled:process.env.INVOICE_EMAIL_ENABLED==='true',contact_version:Number(record.contact_version||0)+1,contact_updated_by:actor,contact_updated_at:new Date().toISOString()}
  // Persist the send intent before updating the order so retries can reconcile
  // it; no payment sessions, captured data or amount are changed here.
  await db().query('UPDATE d4u_content_record SET payload=$2,updated_at=now() WHERE key=$1 AND deleted_at IS NULL',['invoice:'+record.display_id,JSON.stringify(next)])
  if(email!==record.email)await db().query(`UPDATE d4u_content_record SET payload=payload||'{"state":"canceled","last_error":"RECIPIENT_CHANGED"}'::jsonb,updated_at=now() WHERE key LIKE 'invoice-mail:%' AND payload->>'order_id'=$1 AND payload->>'channel'='customer' AND payload->>'customer_recipient'<>$2 AND payload->>'state' IN ('pending','retry') AND deleted_at IS NULL`,[record.order_id,email])
  // Invoice recipient and payer email are separate after payment begins.
  const hasPaymentAttempt=!!order.invoice_protection?.attempt || (order.payment_collections||[]).some((p:any)=>p.payment_sessions?.length||p.payments?.length)
  if(email!==record.email&&!hasPaymentAttempt)await scope.resolve(Modules.ORDER).updateOrders(order.id,{email})
  const view=invoiceView(next,await invoiceOrder(scope,next),true)
  try{await enqueueInvoiceEmail(next,view)}catch{scope.resolve('logger').warn('Invoice email queue will be reconciled')}
  return {invoice:view}
 })
}
export function cleanInvoiceAddress(input:any){
  const address:any={}
  for(const field of ["first_name","last_name","address_1","address_2","city","province","postal_code","country_code","phone"]){
    address[field]=typeof input?.[field]==='string'?input[field].trim():''
    if(address[field].length>200)throw invalid("Address fields must be 200 characters or fewer.")
  }
  if(["first_name","last_name","address_1","city","country_code","phone"].some(k=>!address[k]))throw invalid("Please complete your name, street, city, country and phone.")
  address.country_code=address.country_code.toLowerCase()
  if(!/^[a-z]{2}$/.test(address.country_code))throw invalid("Select a valid country.")
  if(['us','ca'].includes(address.country_code)&&(!address.province||!address.postal_code))
    throw invalid('Please complete the state or province and postal code.')
  const parsedPhone=parseAndNormalizePaymentPhone(address.phone,address.country_code)
  if(!parsedPhone.ok)throw invalid(parsedPhone.error)
  address.phone=parsedPhone.value.e164
  return address
}
export function invoicePaymentChoice(record:any,order:any){
  const active=(order.payment_collections||[]).flatMap((c:any)=>c.payment_sessions||[]).find((s:any)=>!['error','canceled'].includes(s.status))
  const protectedProvider=order.invoice_protection?.status && order.invoice_protection.attempt?.provider_id
  return {provider_id:protectedProvider||record.payment_provider||active?.provider_id||'pp_paypal_paypal',version:Number(record.payment_version||0)}
}
export const OCEAN_INVOICE_PROVIDERS=['pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment',...plans.map(p=>p.id)]
export function validateInvoiceProvider(provider:string,appleEnabled=process.env.APPLEPAY_ENABLED==='true'){
  if(!['pp_paypal_paypal',...OCEAN_INVOICE_PROVIDERS].includes(provider))throw invalid('Choose an available payment method.')
  if(provider==='pp_oceanpayment-applepay_oceanpayment'&&!appleEnabled)throw invalid('Apple Pay is not enabled on this store.')
}
function assertInvoicePayable(status:string){
  if(canPayInvoice(status))return
  const notices:Record<string,string>={paid:'This invoice has already been paid.',approved:'The provider approved this payment. Please do not pay again.',canceled:'This invoice is canceled.',refunded:'This invoice has been refunded.',on_hold:'Payment is awaiting confirmation. Please do not pay again.'}
  throw invalid(notices[status]||'This invoice cannot be paid.')
}
export function assertInvoiceChoice(choice:any,input:any){
  if(input.payment_version!==choice.version||input.provider_id!==choice.provider_id)throw invalid("The payment method changed in another page. Refresh this page before paying.")
}
const paypalExpiryMs = 3 * 60 * 60 * 1000
const unconfirmed = () => invalid('Cancellation has not been confirmed. Check the payment status before paying again.')

// A missing order is only a candidate for expiry. Recheck local state after
// the network call, under the same invoice evidence lock as recordEvidence.
async function switchAfterPayPalExpiry(record:any, next:any, sessions:any[]) {
  return accountDatabase(db()).run(work=>work.transaction(async tx=>{
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      [JSON.stringify([businessEnvironment(),'invoice',record.order_id])])
    for (const session of sessions) {
      const {rows} = await tx.query(`SELECT id FROM payment_session
        WHERE id=$1 AND payment_collection_id=$2 AND provider_id='pp_paypal_paypal'
          AND deleted_at IS NULL AND status='pending' AND authorized_at IS NULL
          AND created_at <= now() - interval '3 hours' AND amount=$3 AND lower(currency_code)=lower($4)
          AND data->>'invoice_number'=$5 AND data->>'invoice_payment_version'=$6
          AND data->'binding'=$7::jsonb AND data->>'seal'=$8 AND data->>'capture_id' IS NULL
        FOR UPDATE`,[session.id,record.payment_collection_id,record.amount,record.currency_code,
        String(record.display_id),String(record.payment_version??0),session.data.binding,session.data.seal])
      if (rows.length!==1) return false
    }
    // Check both receipt namespaces, all evidence outcomes and even partial
    // captures at the write. Keep the signed sessions intact for late callbacks.
    const {rows} = await tx.query(`UPDATE d4u_content_record SET payload=$2,updated_at=now()
      WHERE key=$1 AND deleted_at IS NULL AND payload=$3::jsonb
        AND EXISTS (SELECT 1 FROM payment_collection pc WHERE pc.id=$4 AND pc.deleted_at IS NULL
          AND coalesce(pc.authorized_amount,0)=0 AND coalesce(pc.captured_amount,0)=0 AND coalesce(pc.refunded_amount,0)=0)
        AND NOT EXISTS (SELECT 1 FROM payment_session s JOIN d4u_content_record r
          ON r.key IN ('paypal-receipt:'||s.id,'ocean-receipt:'||s.id)
          WHERE s.payment_collection_id=$4 AND r.deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e
          WHERE (e.target_type='invoice' AND e.target_ref=$5) OR e.session_id IN
            (SELECT id FROM payment_session WHERE payment_collection_id=$4))
        AND NOT EXISTS (SELECT 1 FROM payment p WHERE p.payment_collection_id=$4 AND p.deleted_at IS NULL
          AND (p.captured_at IS NOT NULL OR p.data->>'capture_id' IS NOT NULL OR EXISTS
            (SELECT 1 FROM capture c WHERE c.payment_id=p.id AND c.deleted_at IS NULL)))
      RETURNING key`,['invoice:'+record.display_id,JSON.stringify(next),JSON.stringify(record),record.payment_collection_id,record.order_id])
    return rows.length===1
  }))
}

async function retireInvoiceSelection(scope:any,record:any,order:any,next:any,
  sessions = order.payment_collections.find((c:any)=>c.id===record.payment_collection_id)?.payment_sessions ?? []) {
  const missing: { session:any; warn:(code:string,retired:boolean)=>void }[] = []
  for (const session of sessions) {
    const paypal = session.provider_id==='pp_paypal_paypal'
    if (!currentInvoiceSession(record,session) ||
        (invoiceAttemptFailed(session,order.invoice_receipts) && !(paypal && session.status==='pending' && !order.invoice_receipts[invoiceAttemptKey(session)]?.safe_to_retry))) continue
    const data = session.data, binding = data?.binding
    const created = session.created_at
    const age = created instanceof Date || typeof created==='string' ? Date.now()-new Date(created).getTime() : NaN
    let httpStatus:number|null = null, gatewayErrorName:string|null = null, code = 'INVALID_SESSION'
    const warn = (code:string,retired:boolean) => scope.resolve('logger').warn(JSON.stringify({
      event:'invoice_selection_retirement',order_id:record.order_id,invoice_number:record.display_id,
      payment_version:record.payment_version??0,provider_id:session.provider_id,session_id:session.id,
      session_age_seconds:Number.isFinite(age)?Math.floor(age/1000):null,http_status:httpStatus,
      gateway_error_name:gatewayErrorName,code,retired,
    }))
    if (paypal && (session.authorized_at!=null || session.deleted_at || data?.capture_id!=null ||
        order.invoice_receipts[invoiceAttemptKey(session)] || capturedSessions(order).length ||
        order.payment_collections.some((c:any)=>Number(c.captured_amount)>0 || Number(c.refunded_amount)>0))) {
      warn('LOCAL_PAYMENT_EVIDENCE',false)
      throw unconfirmed()
    }
    let retired = false
    if (session.status==='pending' && binding?.session_id===session.id && binding.amount===decimal(record.amount) &&
        binding.currency===record.currency_code.toUpperCase() && !binding.attempt_ref) {
      try {
        if (paypal) {
          const state = await readStorefrontPayPalEvidence(data,session.id,'invoice')
          httpStatus = 200
          code = 'PAYPAL_'+state.toUpperCase()
          retired = ['pending','cancelled','declined'].includes(state)
        } else if (binding.method === (installmentProvider(session.provider_id)?.method ?? (session.provider_id==='pp_oceanpayment-applepay_oceanpayment' ? 'ApplePay' : 'Credit Card')) &&
                   OCEAN_INVOICE_PROVIDERS.includes(session.provider_id)) {
          code = 'OCEAN_UNCONFIRMED'
          const result = await cancelOceanCheckout(data,process.env.COOKIE_SECRET!,order.invoice_receipts[invoiceAttemptKey(session)])
          if (result==='paid') return await completeInvoiceLocked(scope,record,'webhook')
          retired = retiredOcean(result)
        }
      } catch (error) {
        if (error instanceof PayPalRequestError || error instanceof PayPalAuthenticationError) httpStatus = error.status
        if (error instanceof PayPalOrderRequestError) gatewayErrorName = error.gatewayErrorName
        code = error instanceof Error && ['AbortError','TimeoutError'].includes(error.name) ? 'TIMEOUT' : 'UNVERIFIED_RESPONSE'
        if (paypal && error instanceof PayPalOrderRequestError && httpStatus===404 && gatewayErrorName==='RESOURCE_NOT_FOUND') {
          if (!Number.isFinite(age) || age < paypalExpiryMs) code = 'EXPIRY_AGE_UNCONFIRMED'
          else if (binding.invoice_id!==String(record.display_id) || String(data.invoice_number)!==binding.invoice_id ||
                   typeof binding.order_id!=='string' || !/^[A-Z0-9]{1,20}$/.test(binding.order_id)) code = 'INVALID_INVOICE_BINDING'
          else {
            missing.push({session,warn})
            continue
          }
        }
      }
    }
    if (!retired) {
      warn(code,false)
      throw unconfirmed()
    }
  }
  if (missing.length) {
    let retired = false
    try {
      retired = await switchAfterPayPalExpiry(record,next,missing.map(entry=>entry.session))
    } catch {
      for (const entry of missing) entry.warn('LOCAL_CHECK_FAILED',false)
      throw unconfirmed()
    }
    for (const entry of missing) entry.warn(retired?'PAYPAL_EXPIRED':'LOCAL_STATE_CONFLICT',retired)
    if (!retired) throw unconfirmed()
    return
  }
  await db().query("UPDATE d4u_content_record SET payload=$2,updated_at=now() WHERE key=$1 AND deleted_at IS NULL",['invoice:'+record.display_id,JSON.stringify(next)])
}
async function retireUnpaidUnifiedInvoiceForRollback(scope:any, orderId:string) {
  if (process.env.UNIFIED_PAYMENT_INVOICE_ENABLED==='true') return
  const pool=db()
  if (!await hasUnifiedPayments(pool)) return
  const key=invoiceKey(orderId), env=businessEnvironment()
  const candidates=await accountDatabase(pool).run(w=>w.transaction(async tx=>{
    await lockTarget(tx,[key])
    if (await blockedByUnified(tx,[key],undefined,false,false) || await invoiceEvidence(tx,orderId)) return []
    const {rows}=await tx.query(
      `SELECT id,intent_no,status,version,provider_session_id,action_ciphertext,gateway_session_json,
              provider_payment_id,authorized_trade,verified_capture_json,captured_at
         FROM d4u_payment_intent
        WHERE business_env=$1 AND target_type='invoice' AND target_id=$2
          AND status IN ('created','awaiting_customer')`,
      [env,orderId]
    )
    if (!rows.length) return []
    if (rows.some((r:any)=>r.provider_payment_id!==null || r.authorized_trade!==null ||
        r.verified_capture_json!==null || r.captured_at!==null)) return []
    const toInspect:string[]=[]
    for (const r of rows) {
      const {rows:ev}=await tx.query(
        `SELECT 1 FROM d4u_payment_gateway_evidence WHERE business_env=$1 AND session_id=$2 LIMIT 1`,
        [env,r.intent_no]
      )
      if (ev.length) return []
      if (r.provider_session_id===null && r.gateway_session_json===null &&
          (r.status==='created' || r.action_ciphertext===null)) {
        await tx.query(
          `UPDATE d4u_payment_intent
              SET status='cancelled',failure_code=NULL,action_ciphertext=NULL,
                  capture_lease_token=NULL,capture_lease_until=NULL,next_recovery_at=NULL,
                  version=version+1,updated_at=now()
            WHERE id=$1 AND version=$2 AND status IN ('created','awaiting_customer')
              AND provider_payment_id IS NULL AND authorized_trade IS NULL
              AND verified_capture_json IS NULL AND captured_at IS NULL`,
          [r.id,r.version]
        )
      } else {
        toInspect.push(r.id)
      }
    }
    return toInspect
  }))
  if (!candidates.length) return
  const { paymentCore }: typeof import('../modules/unified-payment/runtime') = require('../modules/unified-payment/runtime')
  const core=paymentCore(scope)
  for (const id of candidates) {
    await core.retireRollback(id)
  }
}
function legacyInvoiceWrite<T>(scope:any,record:any,write:(current:any)=>Promise<T>,staff=false):Promise<T>{
  const busy=():never=>{
    if (staff) throw new MedusaError(MedusaError.Types.CONFLICT,
      'Resolve the existing payment before changing this invoice.','INVOICE_ON_HOLD')
    throw new MedusaError(MedusaError.Types.CONFLICT,
      'Cancellation has not been confirmed. Check the payment status before paying again.','INVOICE_ON_HOLD')
  }
  if (isD4uInvoiceRecord(record)) {
    const run = async () => {
      const current = await invoiceRecord(String(record.display_id))
      const targetId = isD4uInvoiceRecord(current) ? current.payment_target_id : current.order_id
      return withLegacyClaim(db(), invoiceKey(targetId), busy, () => write(current), staff ? async tx => {
        if (await invoiceEvidence(tx, targetId)) busy()
      } : undefined, !staff)
    }
    return run()
  }
  return scope.resolve(Modules.LOCKING).execute(invoicePaymentLock(record),async()=>{
    const current=await invoiceRecord(String(record.display_id))
    if (!staff) await retireUnpaidUnifiedInvoiceForRollback(scope,current.order_id)
    // Check both ledgers under the same target lock. Only the durable claim
    // spans the Medusa workflow, never an open PostgreSQL transaction.
    return withLegacyClaim(db(),invoiceKey(current.order_id),busy,()=>write(current),staff?async tx=>{
      if (await invoiceEvidence(tx,current.order_id)) busy()
    }:undefined,!staff)
  },{timeout:staff?30:8})
}
export function invoiceStaffWrite<T>(scope:any,record:any,write:(current:any)=>Promise<T>) {
  return legacyInvoiceWrite(scope,record,write,true)
}
function assertLegacyPaymentCollection(record: any) {
  if (isD4uInvoiceRecord(record) || !record?.payment_collection_id) {
    throw new MedusaError(
      MedusaError.Types.CONFLICT,
      'This invoice requires unified checkout.',
      'UNIFIED_CHECKOUT_REQUIRED',
    )
  }
}
export async function changeInvoicePaymentMethod(scope:any,record:any,input:any){
  assertLegacyPaymentCollection(record)
  return legacyInvoiceWrite(scope,record,async record=>{
    assertLegacyPaymentCollection(record)
    const order=await invoiceOrder(scope,record),view=invoiceView(record,order)
    assertInvoicePayable(view.status)
    if (await allocatedInvoice(record.order_id)) return completeInvoiceLocked(scope,record,'webhook')
    const provider=String(input.provider_id||''),choice=invoicePaymentChoice(record,order)
    validateInvoiceProvider(provider,order.payment_settings?.applepay_enabled===true)
    if(!order.payment_settings.methods.some((method:any)=>method.id===provider&&method.enabled))throw invalid('This payment method is no longer available. Please choose another method.')
    await assertMethodEnabled(provider)
    if(input.payment_version!==choice.version)throw invalid('The payment method changed in another page. Refresh this page before switching.')
    if(provider===choice.provider_id)return {invoice:view}
    // Preserve both families' signed sessions for late callbacks. The version
    // fences stale checkout actions without deleting the funds reference.
    const next={...record,payment_provider:provider,payment_version:choice.version+1}
    delete next.installment_return_session_id
    delete next.klarna_return_session_id
    const settled=await retireInvoiceSelection(scope,record,order,next)
    if (settled) return settled
    return {invoice:invoiceView(next,await invoiceOrder(scope,next))}
  })
}
async function canSupersedeOceanSession(scope:any,record:any,order:any,session:any): Promise<boolean> {
  if (session.authorized_at!=null || session.deleted_at || session.data?.capture_id!=null ||
      capturedSessions(order).length ||
      order.payment_collections.some((c:any)=>Number(c.captured_amount)>0 || Number(c.refunded_amount)>0)) {
    return false
  }
  const receipt = order.invoice_receipts?.[invoiceAttemptKey(session)]
  if (receipt && !invoiceAttemptFailed(session, order.invoice_receipts)) {
    return false
  }
  const data = session.data, binding = data?.binding
  if (OCEAN_INVOICE_PROVIDERS.includes(session.provider_id) && session.status==='pending' && binding?.session_id===session.id) {
    const result = await cancelOceanCheckout(data,process.env.COOKIE_SECRET!,receipt)
    if (result==='paid') await completeInvoiceLocked(scope,record,'webhook')
    return retiredOcean(result)
  }
  return !OCEAN_INVOICE_PROVIDERS.includes(session.provider_id)
}
// A retry can find a pre-upgrade signed form or a session older than its
// return capability. Retire it through normal provider checks before reuse.
function reusableInvoiceReturn(record:InvoiceLink,data:any) {
  const paths=[data.return_path,data.cancel_path,data.back_path,data.fields?.backUrl]
  return paths.every(path=>{
    if (path==null) return true
    if (typeof path!=='string') return false
    const key=/^(?:https?:\/\/[^/]+)?\/pay\/(irt_[^?]+)(?:\?payment_return=1)?$/.exec(path)?.[1]
    return !!key && validInvoiceKey(record,key)
  })
}
export async function beginInvoicePayment(scope:any,record:any,input:any,ip:string,client?:TrackingClient,returnKey?:string){
  assertLegacyPaymentCollection(record)
  return legacyInvoiceWrite(scope,record,async record=>{
    assertLegacyPaymentCollection(record)
    const order=await invoiceOrder(scope,record),view=invoiceView(record,order)
    assertInvoicePayable(view.status)
    if (await allocatedInvoice(record.order_id)) {
      await completeInvoiceLocked(scope,record,'webhook')
      throw invalid('This invoice has already been paid.')
    }
    if(decimal(Number(order.total))!==decimal(record.amount))throw invalid("This invoice was changed. Please contact the sender for an updated payment link.")
    const provider=String(input.provider_id||"")
    validateInvoiceProvider(provider,order.payment_settings?.applepay_enabled===true)
    if(!order.payment_settings.methods.some((method:any)=>method.id===provider&&method.enabled))throw invalid('This payment method is no longer available. Please choose another method.')
    await assertMethodEnabled(provider)
    const choice=invoicePaymentChoice(record,order)
    if(input.payment_version!==undefined&&Number(input.payment_version)!==choice.version)throw invalid("Payment options were updated. Refresh this page before paying.")
    const shipping=cleanInvoiceAddress(input.shipping_address),billing=input.same_address!==false?shipping:cleanInvoiceAddress(input.billing_address)
    const email=typeof input.email==='string'?input.email.trim().toLowerCase():''
    if(!validInvoiceEmail(email))throw invalid("Enter a valid email address.")
    if (input.order_notification_consent !== undefined && typeof input.order_notification_consent !== 'boolean') {
      throw invalid("Invalid notification preference.")
    }
    const consentGranted = typeof input.order_notification_consent === 'boolean' ? input.order_notification_consent : undefined
    const consentRecord = consentGranted !== undefined
      ? buildOrderNotificationConsentRecord(consentGranted, { sourcePath: '/pay' })
      : undefined
    const freeze=(sessionId:string,payerClient?:TrackingClient)=>freezePaymentContact(db(),{payerClient,session_id:sessionId,collection_id:record.payment_collection_id,
      provider_id:provider,target_type:'invoice',target_id:order.id,payment_version:String(record.payment_version||0),
      customer_id:order.customer_id,owner_email:order.email,email,shipping_address:shipping,billing_address:billing,
      ...(consentRecord && { order_notification_consent: consentRecord }),
      amount:record.amount,currency_code:record.currency_code})
    if (consentGranted === true) {
      await recordCheckoutSmsConsentAudit(db(), {
        first_name: shipping.first_name ?? billing.first_name,
        last_name: shipping.last_name ?? billing.last_name,
        email,
        phone: shipping.phone ?? billing.phone,
        source_url: '/pay',
        ip_address: ip || client?.client_ip_address,
        user_agent: client?.client_user_agent,
      })
    }
    const service=scope.resolve(Modules.PAYMENT),sessions=await service.listPaymentSessions({payment_collection_id:record.payment_collection_id})
    let needsVersionBump = provider !== choice.provider_id
    const active = sessions.filter((s:any)=>currentInvoiceSession(record,s))
    const stalePayPal = active.some((s:any)=>s.provider_id==='pp_paypal_paypal' &&
      Date.now()-new Date(s.created_at).getTime()>=paypalExpiryMs)
    for(const session of active){
      if(invoiceAttemptFailed(session,order.invoice_receipts)){
        // Preserve sealed references for a late Ocean debit after a confirmed failure.
        if (session.data?.binding && OCEAN_INVOICE_PROVIDERS.includes(session.provider_id)) needsVersionBump=true
        else await service.deletePaymentSession(session.id)
        continue
      }
      const sameContact = session.provider_id===provider &&
        seal(session.data.billing_address,'address-comparison')===seal(billing,'address-comparison') &&
        session.data.email===email &&
        (!session.data.shipping_address || seal(session.data.shipping_address,'address-comparison')===seal(shipping,'address-comparison'))
      if(sameContact && !stalePayPal && !needsVersionBump && reusableInvoiceReturn(record,session.data)){
        // Repair a lost acknowledgement only from a session containing both original addresses.
        if (session.data.shipping_address) await freeze(session.id)
        return {session:{id:session.id,provider_id:session.provider_id,data:session.data},payment_choice:{provider_id:provider,version:Number(record.payment_version||0)}}
      }
      if (session.provider_id!=='pp_paypal_paypal' && !await canSupersedeOceanSession(scope,record,order,session))
        throw unconfirmed()
      needsVersionBump = true
    }
    if (needsVersionBump) {
      const next = {...record,payment_provider:provider,payment_version:choice.version+1}
      delete next.installment_return_session_id
      delete next.klarna_return_session_id
      // Reuse the same locked evidence checks as an explicit method switch,
      // including for a same-contact retry of an expired PayPal redirect.
      const paypal = active.filter((s:any)=>s.provider_id==='pp_paypal_paypal')
      if (paypal.length) await retireInvoiceSelection(scope,record,order,next,paypal)
      else await db().query("UPDATE d4u_content_record SET payload=$2,updated_at=now() WHERE key=$1 AND deleted_at IS NULL",['invoice:'+record.display_id,JSON.stringify(next)])
      record = next
    }
    // Never publish the next payer on the invoice while another provider may still win.
    if (returnKey?.startsWith('irt_') && !validInvoiceKey(record,returnKey)) throw invalidLink()
    const path='/pay/'+(returnKey?.startsWith('irt_') ? returnKey : invoiceReturnToken(record))
    const returnPath=path+'?payment_return=1'
    const result=await service.createPaymentSession(record.payment_collection_id,{provider_id:provider,amount:record.amount,currency_code:record.currency_code,
      data:{shipping_address:shipping,billing_address:billing,email,ip_address:ip,invoice_number:record.display_id,
        installment_items:installmentItems(order),
        invoice_payment_version:Number(record.payment_version||0),return_path:returnPath,cancel_path:path,back_path:returnPath}})
    // A repaired older session above must never inherit the retrying device.
    await freeze(result.id,client)
    return {session:{id:result.id,provider_id:result.provider_id,data:result.data},payment_choice:{provider_id:provider,version:Number(record.payment_version||0)}}
  })
}
// A recovery may only finish the specific installment that supplied the
// stored success. Never fall back to another session (especially PayPal).
export type InstallmentRecovery = {sessionId:string; transactionId:string}
type InvoiceSource=InstallmentRecovery|{paypalSession:string;orderId:string}|'payment_return'|'webhook'
export async function completeInvoicePayment(scope:any,record:any,source:InvoiceSource='webhook'){
  assertLegacyPaymentCollection(record)
  return scope.resolve(Modules.LOCKING).execute(invoicePaymentLock(record),
    ()=>completeInvoiceLocked(scope,record,source),{timeout:8})
}
async function completeInvoiceLocked(scope:any,record:any,source:InvoiceSource){
  try { return await postInvoice(scope,record,source) }
  catch (error) {
    if (process.env.PAYMENT_ALERT_FEISHU_ENABLED==='true' && process.env.PAYMENT_ALERT_FEISHU_CHAT_ID) {
      void db().query(`SELECT session_id,psp_transaction_id,gateway_family FROM d4u_payment_gateway_evidence
        WHERE business_env=$1 AND target_type='invoice' AND target_ref=$2 AND allocation_status='allocated'`,
        [businessEnvironment(),record.order_id]).then(({rows:[winner]})=>{
          if (winner) paymentAlert('invoice_posting_failed',record.order_id,{session:winner.session_id,
            ref:record.display_id,email:record.email,amount:record.amount,currency:record.currency_code,
            transaction:winner.psp_transaction_id,channel:winner.gateway_family})
        }).catch(()=>{})
    }
    throw error
  }
}
async function postInvoice(scope:any,record:any,source:InvoiceSource){
    const recovery=typeof source==='object' && 'transactionId' in source?source:undefined
    const approval=typeof source==='object' && 'paypalSession' in source?source:undefined
    const original=record
    record=await invoiceRecord(String(record.display_id))
    if((recovery || approval) && (record.order_id!==original.order_id || record.payment_collection_id!==original.payment_collection_id))
      throw invalid('Invoice changed before reconciliation.')
    let order=await invoiceOrder(scope,record)
    if(['canceled','cancelled'].includes(order.status))throw invalid('This invoice is canceled.')
    const view=invoiceView(record,order)
    if(view.status==='paid'||view.status==='refunded'||order.legacy_status==='canceled')return {invoice:view}
    if (await blockedByUnified(db(),[invoiceKey(record.order_id)]) ||
        (await db().query(`SELECT 1 FROM d4u_payment_gateway_evidence WHERE business_env=$1 AND target_type='invoice'
          AND target_ref=$2 AND allocation_status='manual_resolution_required'`,[businessEnvironment(),record.order_id])).rows.length)
      throw unconfirmed()
    const service=scope.resolve(Modules.PAYMENT),sessions=await service.listPaymentSessions({payment_collection_id:record.payment_collection_id})
    // A signed successful card receipt, including an earlier selection, wins before any new PayPal capture.
    const confirmed:any[]=[]
    for(const session of sessions){
      if(!OCEAN_INVOICE_PROVIDERS.includes(session.provider_id))continue
      const receipt=order.invoice_receipts[invoiceAttemptKey(session)]
      if(oceanFinality('notification',receipt,session.data?.binding)==='captured')confirmed.push(session)
    }
    const {rows:[winner]}=await db().query("SELECT session_id FROM d4u_payment_gateway_evidence WHERE business_env=$1 AND target_type='invoice' AND target_ref=$2 AND allocation_status='allocated'",
      [businessEnvironment(),record.order_id])
    if (order.legacy_status==='on_hold' && !winner && !confirmed.length) return {invoice:view}
    const candidates=winner?sessions.filter((s:any)=>s.id===winner.session_id)
      :confirmed.length?confirmed:sessions.filter((s:any)=>currentInvoiceSession(record,s)&&!invoiceAttemptFailed(s,order.invoice_receipts))
    if(approval){
      // Re-check inside the same lock as begin/switch. Never fall through to a newer candidate.
      const [session]=candidates
      if(view.status!=='unpaid' || candidates.length!==1 || session.id!==approval.paypalSession ||
          session.provider_id!=='pp_paypal_paypal' || session.status!=='pending' || session.deleted_at ||
          !currentInvoiceSession(record,session) || session.data?.binding?.session_id!==session.id ||
          session.data.binding.order_id!==approval.orderId || session.data.binding.invoice_id!==String(record.display_id) ||
          decimal(order.total)!==decimal(record.amount) || decimal(session.amount)!==decimal(record.amount) ||
          order.currency_code!==record.currency_code || session.currency_code!==record.currency_code ||
          order.payment_collections.some((c:any)=>c.payments?.length || Number(c.captured_amount)>0 || Number(c.refunded_amount)>0))
        return {invoice:view}
    }
    if(recovery){
      const [session]=confirmed
      const receipt=session && order.invoice_receipts[invoiceAttemptKey(session)]
      if(confirmed.length!==1 || candidates.length!==1 || candidates[0].id!==session.id ||
        session.id!==recovery.sessionId || !installmentProvider(session.provider_id) ||
        session.data?.mode!=='installment' || session.data.binding?.session_id!==session.id ||
        session.data.binding?.trade_id!==recovery.transactionId || receipt.payment_id!==recovery.transactionId ||
        session.status!=='pending' ||
        decimal(order.total)!==decimal(record.amount) || decimal(session.amount)!==decimal(record.amount) ||
        order.currency_code!==record.currency_code || session.currency_code!==record.currency_code ||
        order.payment_collections.some((c:any)=>c.payments?.length || Number(c.captured_amount)>0 || Number(c.refunded_amount)>0))
        throw invalid('Installment receipt requires manual review.')
    }
    for(const session of candidates){
      // The browser can come back from a closed wallet or 3DS before any
      // notification. Keep the form accessible, without retrying authorization.
      if (OCEAN_INVOICE_PROVIDERS.includes(session.provider_id) &&
          oceanFinality('notification',order.invoice_receipts[invoiceAttemptKey(session)],session.data?.binding)!=='captured') continue
      try{const payment=await service.authorizePaymentSession(session.id,{});if(payment)await capturePaymentWorkflow(scope).run({input:{payment_id:payment.id}})}
      catch(error){
        const invoice=invoiceView(record,await invoiceOrder(scope,record))
        if (winner || confirmed.length || (await allocatedInvoice(record.order_id))) throw error
        if(['failed','on_hold','approved'].includes(invoice.status))return {invoice}
        throw invalid('Payment has not been confirmed. Please complete payment or try again shortly.')
      }
      order=await invoiceOrder(scope,record)
      if(invoiceView(record,order).status==='paid')break
    }
    order=await invoiceOrder(scope,record)
    const invoice=invoiceView(record,order)
    if (!['paid','refunded'].includes(invoice.status) && (winner || confirmed.length || (await allocatedInvoice(record.order_id))))
      throw new Error('Captured invoice awaiting posting')
    return {invoice}
}
export async function allocatedInvoice(order:string) {
  return await blockedByUnified(db(),[invoiceKey(order)]) || !!await invoiceEvidence(db(),order)
}
export async function invoiceForSession(scope:any,sessionId:string){
  const session=await scope.resolve(Modules.PAYMENT).retrievePaymentSession(sessionId)
  if(!session.data?.invoice_number)return null
  const record=await invoiceRecord(String(session.data.invoice_number))
  return record.payment_collection_id===session.payment_collection_id?record:null
}
