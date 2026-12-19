import type { MedusaRequest,MedusaResponse } from "@medusajs/framework/http"
import { invoiceRecord,invoiceOrder,invoiceView } from "../../../../lib/invoices"
import { invoiceReceiptPayment } from '../../../../lib/invoice-receipt'
export async function GET(req:MedusaRequest,res:MedusaResponse){
  const record=await invoiceRecord(req.params.number,String(req.headers['x-invoice-key']||''))
  res.setHeader('Cache-Control','private, no-store')
  const order=await invoiceOrder(req.scope,record)
  const invoice=invoiceView(record,order)
  if(invoice.status==='paid')invoice.receipt_payment=invoiceReceiptPayment(order.payment_collections??[],invoice.amount)
  res.json({invoice})
}
