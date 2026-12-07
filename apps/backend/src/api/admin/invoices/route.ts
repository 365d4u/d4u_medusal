import type { AuthenticatedMedusaRequest,MedusaResponse } from "@medusajs/framework/http"
import { database } from "../../../modules/payment-shared/security"
import { createInvoice,invoiceOrder,invoiceView } from "../../../lib/invoices"
import { listInvoiceReport } from '../../../lib/invoice-reporting'
export async function GET(req:AuthenticatedMedusaRequest,res:MedusaResponse){
  res.json(await listInvoiceReport(req.scope,req.query))
}
export async function POST(req:AuthenticatedMedusaRequest,res:MedusaResponse){
  const invoice=await createInvoice(req.scope,req.body,req.auth_context.actor_id,String(req.headers['idempotency-key']||''))
  res.status(201).json({invoice})
}
