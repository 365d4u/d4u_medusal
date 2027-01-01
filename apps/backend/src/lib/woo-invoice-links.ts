import { legacyPaymentStatus } from './woo-payment-status'
import { MedusaError, Modules } from '@medusajs/framework/utils'
import { database, equal, sha256 } from '../modules/payment-shared/security'
import { websiteTransaction } from '../worker/enqueue'
import { parseUnifiedInvoiceDisplayId } from '../shared/contracts'
import { checkoutPaymentSettings } from './store-management'
import { findD4uInvoiceByDisplayId, hasD4uInvoiceTable } from './invoice-pg'
import { createInvoice, invoicePayPath, invoicePaymentLock, invoiceView, validInvoiceKey } from './invoices'

const db=()=>database(process.env.DATABASE_URL!)
const missing=()=>new MedusaError(MedusaError.Types.NOT_FOUND,'Invoice not found or payment link is invalid.')
const blocked=()=>new MedusaError(MedusaError.Types.INVALID_DATA,'Invoice unavailable for payment.')

export { legacyPaymentStatus } from './woo-payment-status'

export function legacyTitle(o:any) {
  const names=(o.items||[]).filter((i:any)=>['line_item','fee'].includes(i.type))
    .map((i:any)=>String(i.name||'').replace(/<[^>]*>/g,'').trim()).filter(Boolean)
  const title=names.join(' + ')||'Invoice #'+o.id
  return title.length<=200?title:title.slice(0,196)+'…'
}

async function lookup(number:string, key:string, unified:boolean) {
  const conn = db()
  const [{rows:[row]}, pgRecord] = await Promise.all([
    conn.query(`SELECT l.key_hash,l.alias_hash,l.token,l.amount,
      o.payload AS bill,i.payload AS invoice FROM d4u_woo_payment_link l
      JOIN d4u_content_record o ON o.key='order:'||l.order_number::text AND o.deleted_at IS NULL
      LEFT JOIN d4u_content_record i ON i.key='invoice:'||l.order_number::text AND i.deleted_at IS NULL
      WHERE l.order_number=$1`,[number]),
    findD4uInvoiceByDisplayId(conn, number),
  ])
  if(!row)throw missing()
  if(row.invoice && pgRecord)throw blocked()
  const record = pgRecord ?? row.invoice
  const link={display_id:Number(number),token:row.token}
  const digest=sha256(number+':'+key)
  if(unified?!validInvoiceKey(link,key)
    :!equal(row.key_hash,digest)&&!(row.alias_hash&&equal(row.alias_hash,digest))&&
      !(record && validInvoiceKey(link,key)))throw missing()
  const bill=row.bill
  if(String(bill.id)!==number||bill.type!=='shop_order'||Number(row.amount)!==Number(bill.total_amount))throw blocked()
  if(record && (record.created_by!=='api:woo-bill'||record.token!==link.token||
     Number(record.amount)!==Number(row.amount)||
     (bill.medusa_invoice_id && bill.medusa_invoice_id!==record.order_id)))throw blocked()
  return {link,bill,record}
}

// Read the existing Woo billing snapshot only after the exact link has been verified.
function invoicePrefill(bill:any) {
  const pick=(kind:'shipping'|'billing')=>{
    const a=bill.woo_rest?.[kind]??bill.addresses?.find((row:any)=>row.address_type===kind)
    if (!a) return null
    return {first_name:a.first_name,last_name:a.last_name,address_1:a.address_1,address_2:a.address_2,
      company:a.company,city:a.city,province:a.state??a.province,postal_code:a.postcode??a.postal_code,
      country_code:a.country??a.country_code,phone:a.phone}
  }
  const billing=pick('billing')
  return {email:String(bill.woo_rest?.billing?.email||bill.billing_email||''),
    shipping_address:pick('shipping')??billing,billing_address:billing}
}

// A read only resolves an existing capability. Never allocate an order for a link preview.
export async function resolveWooInvoice(scope:any,number:string|undefined,key:string,action:string) {
  if(process.env.WOO_INVOICE_LINKS_ENABLED!=='true' && !key.startsWith('irt_'))return null
  const unified=number===undefined
  if(unified)number=String(parseUnifiedInvoiceDisplayId(key))
  else if(!/^wc_order_[a-zA-Z0-9]{12,13}$/.test(key))return null
  if(!number||!/^1\d{5}$/.test(number))return null
  const id=number
  const existing=await lookup(id,key,unified)
  const {link,bill,record}=existing
  const status=legacyPaymentStatus(bill)
  const preview=action==='unified-view'
  if(preview && record)return {record,prefill:status==='unpaid'?invoicePrefill(bill):undefined}
  if(record && status==='unpaid' && bill.medusa_invoice_id===record.order_id)return {record}
  if(preview||action==='view'||action==='complete'){
    if (record && status==='unpaid') return {record}
    const amount=Number(bill.total_amount)
    const order={status:'pending',payment_collections:[],metadata:{no_ocean_limit:bill.no_ocean_limit===true},
      payment_settings:await checkoutPaymentSettings(),items:[{title:legacyTitle(bill),quantity:1,unit_price:amount}]}
    const view=invoiceView({...link,order_id:'woo_'+id,amount,currency_code:'usd',created_by:'api:woo-bill',
      customer_note:bill.customer_note||'',created_at:String(bill.date_created_gmt).replace(' ','T')+'Z'},order)
    if(preview && status==='unpaid')Object.assign(view,invoicePrefill(bill))
    view.status=status
    if(status!=='unpaid')view.payment_methods=[]
    return {view}
  }
  if(status!=='unpaid')throw blocked()
  const bindArchiveInTx = async (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> }, orderId: string) => {
    const { rows: [locked] } = await tx.query(
      `SELECT l.token, l.amount, o.payload AS bill
         FROM d4u_woo_payment_link l
         JOIN d4u_content_record o ON o.key = 'order:' || l.order_number::text AND o.deleted_at IS NULL
        WHERE l.order_number = $1
        FOR UPDATE OF o`,
      [id],
    )
    if (!locked) throw blocked()
    const lockedBill = locked.bill
    if (
      String(lockedBill.id) !== id ||
      lockedBill.type !== 'shop_order' ||
      Number(locked.amount) !== Number(lockedBill.total_amount) ||
      locked.token !== link.token ||
      legacyPaymentStatus(lockedBill) !== 'unpaid'
    ) {
      throw blocked()
    }
    if (lockedBill.medusa_invoice_id && lockedBill.medusa_invoice_id !== orderId) {
      throw blocked()
    }
    const updated = await tx.query(
      `UPDATE d4u_content_record
          SET payload = payload || jsonb_build_object('medusa_invoice_id', $2::text),
              updated_at = now()
        WHERE key = $1
          AND deleted_at IS NULL
          AND (payload->>'medusa_invoice_id' IS NULL OR payload->>'medusa_invoice_id' = $2::text)`,
      ['order:' + id, orderId],
    )
    if (updated.rowCount !== 1) throw blocked()
  }
  const runPromotion = async () => {
    const latest=await lookup(id,key,unified)
    if(legacyPaymentStatus(latest.bill)!=='unpaid')throw blocked()
    if(latest.record) {
      if (latest.bill.medusa_invoice_id !== latest.record.order_id) {
        await websiteTransaction(db(), tx => bindArchiveInTx(tx, latest.record.order_id))
      }
      return {record:latest.record}
    }
    const collisions=await db().query('SELECT metadata FROM "order" WHERE display_id=$1 AND deleted_at IS NULL',[id])
    if(collisions.rows.some(row=>row.metadata?.woo_bill_number!==id||row.metadata?.invoice_created_by!=='api:woo-bill'))throw blocked()
    if(await hasD4uInvoiceTable(db())){
      const pgCollisions=await db().query('SELECT woo_bill_number,created_by FROM public.d4u_invoice WHERE display_id=$1::bigint AND deleted_at IS NULL',[id])
      if(pgCollisions.rows.some(row=>row.woo_bill_number!==id||row.created_by!=='api:woo-bill'))throw blocked()
    }
    const metadata:any={woo_bill_number:id,woo_compat:true,no_ocean_limit:latest.bill.no_ocean_limit===true}
    for(const pair of latest.bill.meta_data||[]){
      if(['is_crm_order','_crm','is_respond_order','_respond','_wc_order_attribution_source_type','cdNo'].includes(pair.key))
        metadata[pair.key]=pair.value
    }
    const requestId=sha256('migrate-woo-invoice:'+id).slice(0,32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5')
    await createInvoice(scope,{items:[{title:legacyTitle(latest.bill),quantity:1,unit_price:Number(latest.bill.total_amount)}],
      note:latest.bill.customer_note||''},'api:woo-bill',requestId,{
      legacy:link,
      metadata,
      suppressEmail:true,
      writeChannel:'woo_bill',
      forceLegacy: action === 'legacy-payment',
      onRecordTx: (tx, info) => bindArchiveInTx(tx, info.orderId),
    })
    const saved=await lookup(id,key,unified)
    if(!saved.record||legacyPaymentStatus(saved.bill)!=='unpaid'||invoicePayPath(saved.record)!==invoicePayPath(link)||
       saved.bill.medusa_invoice_id!==saved.record.order_id)throw blocked()
    return {record:saved.record}
  }
  if (scope?.resolve) {
    return scope.resolve(Modules.LOCKING).execute(invoicePaymentLock({created_by:'api:woo-bill',display_id:id}),runPromotion,{timeout:8})
  }
  return runPromotion()
}
