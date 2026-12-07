import type { MedusaRequest,MedusaResponse } from "@medusajs/framework/http"
import { invoiceRecord,invoiceOrder,invoiceView } from "../../../../lib/invoices"
export async function GET(req:MedusaRequest,res:MedusaResponse){
  const record=await invoiceRecord(req.params.number,String(req.headers['x-invoice-key']||''))
  res.setHeader('Cache-Control','private, no-store')
  res.json({invoice:invoiceView(record,await invoiceOrder(req.scope,record))})
}
