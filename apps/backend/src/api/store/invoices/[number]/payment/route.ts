import type { MedusaRequest,MedusaResponse } from "@medusajs/framework/http"
import { beginInvoicePayment,invoiceRecord } from "../../../../../lib/invoices"
import { trackInvoiceAction } from '../../../../../lib/invoice-activity'
export async function POST(req:MedusaRequest,res:MedusaResponse){
  const record=await invoiceRecord(req.params.number,String(req.headers['x-invoice-key']||''))
  const body=req.body as any
  res.json(await trackInvoiceAction(req.scope,record,'payment',body,()=>beginInvoicePayment(req.scope,record,body,String(body.ip_address||''))))
}
