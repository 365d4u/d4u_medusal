import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { database } from "../../../modules/payment-shared/security"
import { WooRepository } from "../../../lib/woocommerce-repository"
// Project each nested record too. Raw snapshots and arbitrary metadata can contain bearer keys.
function fields(value:any, names:string) {
  const out:Record<string,unknown> = {}
  for (const key of names.split(' ')) {
    const v = value?.[key]
    if (typeof v === 'string' || typeof v === 'number' || v === null) out[key] = v
  }
  return out
}

export function legacyOrderDisplay(order:any) {
  const address = (v:any) => fields(v,'address_type first_name last_name company address_1 address_2 city state postcode country email phone')
  const item = (v:any) => ({
    ...fields(v,'id type name title quantity total'),
    metadata: fields(v?.metadata,'_qty _line_total _fee_amount'),
  })
  return {
    ...fields(order,'id number status currency total_amount total billing_email date_created_gmt date_created payment_method transaction_id customer_note'),
    addresses: Array.isArray(order.addresses) ? order.addresses.map(address) : [],
    billing: order.billing ? address(order.billing) : null,
    shipping: order.shipping ? address(order.shipping) : null,
    items: Array.isArray(order.items) ? order.items.map(item) : [],
    line_items: Array.isArray(order.line_items) ? order.line_items.map(item) : [],
  }
}

export async function GET(req:MedusaRequest,res:MedusaResponse){
  const limit=Math.max(1,Math.min(100,Number(req.query.limit)||30)),offset=Math.max(0,Number(req.query.offset)||0)
  const id=String(req.query.id||"").replace(/\D/g,"")
  const db=database(process.env.DATABASE_URL!)
  const where=`deleted_at IS NULL AND key LIKE 'order:%'${id?" AND key=$3":""}`
  const result=await db.query(`SELECT payload,count(*) OVER() AS count FROM d4u_content_record WHERE ${where} ORDER BY (payload->>'id')::bigint DESC LIMIT $1 OFFSET $2`,id?[limit,offset,`order:${id}`]:[limit,offset])
  const orders=result.rows.map(r=>r.payload)
  const linked=orders.filter(o=>o.medusa_invoice_id)
  if(linked.length){
    const rows=await new WooRepository(req.scope ?? null).summaries(linked.map(o=>String(o.id)))
    for(const order of linked){
      const live=rows.find((row:any)=>row.id===order.medusa_invoice_id)
      if(live && !order.legacy_capture_id) order.status='wc-'+live.status
    }
  }
  res.setHeader('Cache-Control','private, no-store')
  res.json({orders:orders.map(legacyOrderDisplay),count:Number(result.rows[0]?.count||0),limit,offset})
}
