import type { MedusaRequest,MedusaResponse } from "@medusajs/framework/http"
import { completeInvoicePayment,invoiceRecord } from "../../../../../lib/invoices"
import { trackInvoiceAction } from '../../../../../lib/invoice-activity'
export async function POST(req:MedusaRequest,res:MedusaResponse){
  const record=await invoiceRecord(req.params.number,String(req.headers['x-invoice-key']||''))
  res.json(await trackInvoiceAction(req.scope,record,'complete',{},()=>completeInvoicePayment(req.scope,record)))
}
