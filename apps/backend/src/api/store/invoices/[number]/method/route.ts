import type { MedusaRequest,MedusaResponse } from "@medusajs/framework/http"
import { changeInvoicePaymentMethod,invoiceRecord } from "../../../../../lib/invoices"
import { trackInvoiceAction } from '../../../../../lib/invoice-activity'
export async function POST(req:MedusaRequest,res:MedusaResponse){
 const record=await invoiceRecord(req.params.number,String(req.headers['x-invoice-key']||''))
 res.json(await trackInvoiceAction(req.scope,record,'method',req.body,()=>changeInvoicePaymentMethod(req.scope,record,req.body)))
}
