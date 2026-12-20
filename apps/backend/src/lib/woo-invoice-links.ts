import { MedusaError, Modules } from '@medusajs/framework/utils'
import { database, equal, sha256 } from '../modules/payment-shared/security'
import { parseUnifiedInvoiceDisplayId } from '../shared/contracts'
import { checkoutPaymentSettings } from './store-management'
import { createInvoice, invoicePayPath, invoiceUnifiedToken, invoiceView, validInvoiceKey } from './invoices'

const db=()=>database(process.env.DATABASE_URL!)
const missing=()=>new MedusaError(MedusaError.Types.NOT_FOUND,'Invoice not found or payment link is invalid.')
const blocked=()=>new MedusaError(MedusaError.Types.INVALID_DATA,'Invoice unavailable for payment.')

export function legacyPaymentStatus(o:any) {
  if(o.status==='wc-refunded')return 'refunded'
  if(o.status==='wc-cancelled')return 'canceled'
  if(['wc-processing','wc-completed','wc-paid'].includes(o.status)||o.payment_date||o.legacy_capture_id)return 'paid'
  if(o.currency!=='USD'||!(Number(o.total_amount)>0)||Number(o.total_amount)>1000000||
     (o.status==='wc-pending' && o.transaction_id)||o.legacy_payment_hold)return 'on_hold'
  return o.status==='wc-pending'||o.status==='wc-failed'?'unpaid':'on_hold'
}

export function legacyTitle(o:any) {
  const names=(o.items||[]).filter((i:any)=>['line_item','fee'].includes(i.type))
    .map((i:any)=>String(i.name||'').replace(/<[^>]*>/g,'').trim()).filter(Boolean)
  const title=names.join(' + ')||'Invoice #'+o.id
  return title.length<=200?title:title.slice(0,196)+'…'
}

async function lookup(number:string, key:string, unified:boolean) {
  const {rows:[row]}=await db().query(`SELECT l.key_hash,l.alias_hash,l.token,l.amount,
    o.payload AS bill,i.payload AS invoice FROM d4u_woo_payment_link l
    JOIN d4u_content_record o ON o.key='order:'||l.order_number::text AND o.deleted_at IS NULL
    LEFT JOIN d4u_content_record i ON i.key='invoice:'||l.order_number::text AND i.deleted_at IS NULL
    WHERE l.order_number=$1`,[number])
  if(!row)throw missing()
  const link={display_id:Number(number),token:row.token}
  const digest=sha256(number+':'+key)
  if(unified?!equal(invoiceUnifiedToken(link),key)
    :!equal(row.key_hash,digest)&&!(row.alias_hash&&equal(row.alias_hash,digest))&&
      !(row.invoice && validInvoiceKey(link,key)))throw missing()
  const bill=row.bill
  if(String(bill.id)!==number||bill.type!=='shop_order'||Number(row.amount)!==Number(bill.total_amount))throw blocked()
  if(row.invoice && (row.invoice.created_by!=='api:woo-bill'||row.invoice.token!==link.token||
     Number(row.invoice.amount)!==Number(row.amount)))throw blocked()
  return {link,bill,record:row.invoice}
}

// A read only resolves an existing capability. Never allocate an order for a link preview.
export async function resolveWooInvoice(scope:any,number:string|undefined,key:string,action:string) {
  if(process.env.WOO_INVOICE_LINKS_ENABLED!=='true')return null
  const unified=number===undefined
  if(unified)number=String(parseUnifiedInvoiceDisplayId(key))
  else if(!/^wc_order_[a-zA-Z0-9]{12,13}$/.test(key))return null
  if(!number||!/^1\d{5}$/.test(number))return null
  const id=number
  const existing=await lookup(id,key,unified)
  const {link,bill,record}=existing
  const status=legacyPaymentStatus(bill)
  if(record && status==='unpaid')return {record}
  if(action==='view'||action==='complete'){
    const amount=Number(bill.total_amount)
    const order={status:'pending',payment_collections:[],metadata:{no_ocean_limit:bill.no_ocean_limit===true},
      payment_settings:await checkoutPaymentSettings(),items:[{title:legacyTitle(bill),quantity:1,unit_price:amount}]}
    const view=invoiceView({...link,order_id:'woo_'+id,amount,currency_code:'usd',created_by:'api:woo-bill',
      customer_note:bill.customer_note||'',created_at:String(bill.date_created_gmt).replace(' ','T')+'Z'},order)
    view.status=status
    if(status!=='unpaid')view.payment_methods=[]
    return {view}
  }
  if(status!=='unpaid')throw blocked()
  return scope.resolve(Modules.LOCKING).execute('woo-bill:'+id,async()=>{
    const latest=await lookup(id,key,unified)
    if(legacyPaymentStatus(latest.bill)!=='unpaid')throw blocked()
    if(latest.record)return {record:latest.record}
    const collisions=await db().query('SELECT metadata FROM "order" WHERE display_id=$1 AND deleted_at IS NULL',[id])
    if(collisions.rows.some(row=>row.metadata?.woo_bill_number!==id||row.metadata?.invoice_created_by!=='api:woo-bill'))throw blocked()
    const metadata:any={woo_bill_number:id,woo_compat:true,no_ocean_limit:latest.bill.no_ocean_limit===true}
    for(const pair of latest.bill.meta_data||[]){
      if(['is_crm_order','_crm','is_respond_order','_respond','_wc_order_attribution_source_type','cdNo'].includes(pair.key))
        metadata[pair.key]=pair.value
    }
    const requestId=sha256('migrate-woo-invoice:'+id).slice(0,32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5')
    await createInvoice(scope,{items:[{title:legacyTitle(latest.bill),quantity:1,unit_price:Number(latest.bill.total_amount)}],
      note:latest.bill.customer_note||''},'api:woo-bill',requestId,{legacy:link,metadata,suppressEmail:true})
    const saved=await lookup(id,key,unified)
    if(!saved.record||legacyPaymentStatus(saved.bill)!=='unpaid'||invoicePayPath(saved.record)!==invoicePayPath(link))throw blocked()
    await db().query(`UPDATE d4u_content_record SET payload=payload||jsonb_build_object('medusa_invoice_id',$2::text),
      updated_at=now() WHERE key=$1 AND deleted_at IS NULL`,['order:'+id,saved.record.order_id])
    return {record:saved.record}
  },{timeout:45})
}
