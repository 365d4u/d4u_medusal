import { XMLParser } from 'fast-xml-parser'
import { Modules } from '@medusajs/framework/utils'
import { database, decimal } from '../modules/payment-shared/security'
import { oceanFinality } from '../modules/payment-shared/ocean-finality'
import { verifyNotification } from '../modules/oceanpayment/protocol'
import { unifiedPayPalReference } from '../modules/unified-payment/reference'
import { paypalException, recordPaypalException } from '../modules/paypal/events'
import { PayPalClient, webhookVerification } from '../modules/paypal/client'
import { recordEvidence } from '../modules/payment-shared/evidence'
import { minorUnits } from '../modules/payment-shared/money-amount'
import { invoiceKey, lockTarget } from '../modules/payment-shared/target'
import { paymentAlert } from './payment-alerts'
import { findD4uInvoiceByDisplayId, isD4uInvoiceRecord } from './invoice-pg'
import { invoicePaymentLock, invoicePayPath } from './invoices'
import { legacyPaymentStatus } from './woo-payment-status'

const db=()=>database(process.env.DATABASE_URL!)
const paypal=new PayPalClient()
const invalid=():never=>{throw new Error('Unconfirmed legacy payment')}
type Result={number:string,method:string,transaction:string,amount:string,currency:string,
  state:'captured'|'pending'|'declined'|'refunded',ref?:string}

// Only older Woo sessions use this protocol. New sessions use native provider webhooks.
async function oldPayPal(event:any,headers:Record<string,string>,raw:Buffer):Promise<Result|null>{
  const resource=event?.resource
  if (unifiedPayPalReference(resource)) return null
  const ref=resource?.supplementary_data?.related_ids?.order_id
  const capture=resource?.supplementary_data?.related_ids?.capture_id||resource?.id
  const exception=paypalException(event?.event_type)
  if(!exception && (!/^PAYMENT\.CAPTURE\./.test(event?.event_type||'')||!ref))return null
  const env=process.env
  const opts={client_id:env.PAYPAL_CLIENT_ID!,client_secret:env.PAYPAL_CLIENT_SECRET!,environment:env.PAYPAL_ENVIRONMENT!}
  const webhookId=env.WOO_PAYPAL_WEBHOOK_ID
  if(!webhookId||!headers['paypal-transmission-sig'])return invalid()
  const verify=async()=>{
    const verified=await paypal.request(opts,'/v1/notifications/verify-webhook-signature','POST',
      webhookVerification(webhookId,headers,event,raw))
    if(verified.verification_status!=='SUCCESS')return invalid()
  }
  if(exception) {
    await verify()
    await recordPaypalException(event,env.DATABASE_URL!)
    if(event.event_type!=='PAYMENT.CAPTURE.REFUNDED'||!ref)return null
  }
  if(!/^[A-Z0-9]{1,24}$/.test(ref)||!/^[A-Z0-9]{1,24}$/.test(capture))return invalid()
  const found=await db().query('SELECT order_number FROM d4u_woo_payment_link WHERE paypal_order=$1',[ref])
  if(!found.rows.length)return null
  if(found.rows.length!==1)return invalid()
  if(!exception)await verify()
  const paid=await paypal.request(opts,'/v2/payments/captures/'+capture)
  if(paid.id!==capture||paid.supplementary_data?.related_ids?.order_id!==ref)return invalid()
  const state=paid.status==='COMPLETED'?'captured':paid.status==='REFUNDED'?'refunded':
    ['DENIED','DECLINED','FAILED'].includes(paid.status)?'declined':'pending'
  return {number:String(found.rows[0].order_number),method:'ppcp-gateway',transaction:capture,
    amount:paid.amount.value,currency:paid.amount.currency_code,state}
}

export function oldOcean(gateway:string,data:any,env:NodeJS.ProcessEnv=process.env):Result{
  const config:Record<string,[string,string,string]>={
    applepay:['OCEAN_APPLEPAY','oceanapplepay',''],
    card:['OCEAN','oceancreditcardonepage',''],
    klarna:['WOO_KLARNA','oceanpayment_klarana','K'],
    afterpay:['WOO_AFTERPAY','oceanpayment_afterpay','A'],
  }
  if(!Object.hasOwn(config,gateway))return invalid()
  const [prefix,method,letter]=config[gateway]
  const ref=String(data.order_number||'')
  const number=letter?new RegExp('^'+letter+'(1[0-9]{5})-[a-f0-9]{20}$').exec(ref)?.[1]:ref
  if(!number||!/^1\d{5}$/.test(number)||!data.payment_id||data.notice_type&&data.notice_type!=='transaction')return invalid()
  const account=letter?env[prefix+'_ACCOUNT']:env.OCEAN_ACCOUNT
  verifyNotification(data,account!,env[prefix+'_TERMINAL']!,env[prefix+'_SECURE_CODE']!)
  return {number,method,transaction:String(data.payment_id),amount:data.order_amount,currency:data.order_currency,
    state:oceanFinality('notification',data,letter ? {
      session_id:ref,order_number:ref,trade_id:data.payment_id,method:letter==='K'?'Klarna':'Afterpay',
    } : undefined),...(letter?{ref}:{})}
}

async function persist(r:Result,returning:boolean){
  const c=await db().connect()
  try{
    for (let attempt = 0; attempt < 2; attempt++) {
      // Resolve any existing invoice target ID before BEGIN so we always acquire
      // lockTarget(invoiceKey(targetId)) BEFORE locking `order:<number> FOR UPDATE`.
      // This matches the lock order of UnifiedPaymentCore/guardLegacy/voidD4uInvoicePg
      // and eliminates any possibility of AB-BA deadlock.
      let preTargetId: string | null = null
      if (!returning) {
        const [prePg, preLegacy] = await Promise.all([
          findD4uInvoiceByDisplayId(c, r.number),
          c.query<{ order_id: string | null }>(
            `SELECT payload->>'order_id' AS order_id FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL`,
            ['invoice:' + r.number],
          ),
        ])
        if (prePg && preLegacy.rows[0]?.order_id) return invalid()
        preTargetId = prePg?.payment_target_id ?? preLegacy.rows[0]?.order_id ?? null
      }

      await c.query('BEGIN')
      if (!returning && preTargetId) {
        await lockTarget(c, [invoiceKey(preTargetId)])
      }
      const {rows:[row]}=await c.query(`SELECT l.token,l.amount,l.deferred_ref,l.deferred_id,o.payload AS bill,i.payload AS invoice
        FROM d4u_woo_payment_link l JOIN d4u_content_record o ON o.key='order:'||l.order_number AND o.deleted_at IS NULL
        LEFT JOIN d4u_content_record i ON i.key='invoice:'||l.order_number AND i.deleted_at IS NULL
        WHERE l.order_number=$1 FOR UPDATE OF o`,[r.number])
      if(!row||r.currency!=='USD'||row.bill.currency!==r.currency||decimal(r.amount)!==decimal(row.amount)||
          Number(row.bill.total_amount)!==Number(row.amount)||!r.transaction||
          (r.ref&&(row.deferred_ref!==r.ref||row.deferred_id&&row.deferred_id!==r.transaction)))return invalid()
      const path=invoicePayPath({display_id:r.number,token:row.token})
      // Browser returns never prove payment. Only server notifications change the ledger.
      if(!returning){
        const pgInvoice = await findD4uInvoiceByDisplayId(c, r.number)
        if (row.invoice && pgInvoice) return invalid()
        const invoice = pgInvoice ?? row.invoice
        const isPgInvoice = isD4uInvoiceRecord(invoice)
        const actualTargetId = isPgInvoice
          ? invoice.payment_target_id
          : (typeof invoice?.order_id === 'string' && invoice.order_id ? invoice.order_id : null)
        // If a concurrent promotion created an invoice after our pre-check, roll back
        // and retry once so lockTarget(invoiceKey(actualTargetId)) is acquired first.
        if (actualTargetId && actualTargetId !== preTargetId) {
          await c.query('ROLLBACK')
          if (attempt === 0) continue
          return invalid()
        }
        const initial=legacyPaymentStatus(row.bill)
        const wasPaid=['refunded','paid','canceled'].includes(initial)
        const update:any={}
        const audit=await c.query(`INSERT INTO d4u_woo_receipt(order_number,method,transaction_id,state,amount)
          VALUES($1,$2,$3,$4,$5) ON CONFLICT(method,transaction_id,state) DO UPDATE SET
          seen_at=now() WHERE d4u_woo_receipt.order_number=EXCLUDED.order_number AND d4u_woo_receipt.amount=EXCLUDED.amount
          RETURNING order_number`,[r.number,r.method,r.transaction,r.state,r.amount])
        if(!audit.rowCount)return invalid()
        if (row.bill.medusa_invoice_id && row.bill.medusa_invoice_id!==invoice?.order_id) return invalid()
        if (invoice && (invoice.created_by!=='api:woo-bill'||invoice.token!==row.token||
            String(invoice.display_id)!==r.number||!invoice.order_id||(!isPgInvoice && !invoice.payment_collection_id)||
            decimal(invoice.amount)!==decimal(r.amount)||invoice.currency_code!=='usd')) return invalid()
        let extra=false
        if (invoice && r.state==='captured') {
          const family=r.method==='ppcp-gateway'?'paypal':'ocean'
          const hasPrior = isPgInvoice
            ? (invoice.captured_cents > 0 || invoice.status === 'paid')
            : (await c.query(`SELECT 1 FROM payment WHERE payment_collection_id=$1
                AND captured_at IS NOT NULL AND deleted_at IS NULL LIMIT 1`,[invoice.payment_collection_id])).rows.length > 0
          const status=await recordEvidence(c,{family,id:r.transaction,targetType:'invoice',targetRef:invoice.order_id,
            session:'woo:'+r.number,amount:minorUnits(r.amount),currency:r.currency,
            invoiceContact:{number:r.number,email:invoice.email || row.bill.billing?.email},
            extra:hasPrior || (wasPaid && row.bill.transaction_id!==r.transaction)})
          extra=status!=='allocated'
          if (!extra && !wasPaid) paymentAlert('manual_resolution_required','woo:'+r.number,{
            ref:r.number,email:invoice.email || row.bill.billing?.email,amount:r.amount,currency:r.currency,
            channel:family,transaction:r.transaction})
        }
        if (extra) update.legacy_receipt_review=true
        else if(r.state==='refunded'&&row.bill.transaction_id===r.transaction){
          update.status='wc-refunded'
        }else if(r.state==='captured'&&!wasPaid){
          Object.assign(update,{status:'wc-processing',legacy_capture_id:r.transaction,transaction_id:r.transaction,
            payment_date:new Date().toISOString(),payment_method:r.method,legacy_payment_hold:false})
          if(invoice)update.legacy_receipt_review=true
        }else if(r.state==='captured'&&row.bill.transaction_id!==r.transaction){
          update.legacy_receipt_review=true
        }else if(!wasPaid&&r.state==='pending'){
          Object.assign(update,{status:'wc-on-hold',legacy_payment_hold:true,legacy_hold_id:r.transaction})
        }else if(!wasPaid&&r.state==='declined'&&row.bill.legacy_hold_id===r.transaction){
          Object.assign(update,{status:'wc-failed',legacy_payment_hold:false})
        }
        if(Object.keys(update).length)await c.query(`UPDATE d4u_content_record SET payload=payload||$2::jsonb,updated_at=now()
          WHERE key=$1 AND deleted_at IS NULL`,['order:'+r.number,JSON.stringify(update)])
      }
      await c.query('COMMIT')
      return returning?path:null
    }
    return invalid()
  }catch(error){await c.query('ROLLBACK').catch(()=>{});throw error}finally{c.release()}
}

export async function legacyGatewayResult(req:any){
  const gateway=String(req.params.gateway)
  const returning=gateway.endsWith('-return')
  const raw=Buffer.isBuffer(req.body)?req.body.toString('utf8').trim():''
  if(/<!DOCTYPE|<!ENTITY/i.test(raw))return invalid()
  const data=req.method==='GET'?req.query:raw.startsWith('<')?
    new XMLParser({parseTagValue:false,trimValues:false}).parse(raw).response:
    raw.startsWith('{')?JSON.parse(raw):Object.fromEntries(new URLSearchParams(raw))
  const r=gateway==='paypal'?await oldPayPal(data,req.headers,req.body):oldOcean(gateway.replace(/-return$/,''),data)
  if(!r)return null
  if (req.scope?.resolve) {
    return req.scope.resolve(Modules.LOCKING).execute(invoicePaymentLock({created_by:'api:woo-bill',display_id:r.number}),()=>persist(r,returning),{timeout:8})
  }
  return persist(r,returning)
}
