import type { AuthenticatedMedusaRequest,MedusaResponse } from '@medusajs/framework/http'
import { invoiceStaffDetail } from '../../../../lib/invoice-reporting'
import { invoiceRecord,updateInvoiceContact } from '../../../../lib/invoices'
export async function GET(req:AuthenticatedMedusaRequest,res:MedusaResponse){res.setHeader('Cache-Control','private, no-store');res.json(await invoiceStaffDetail(req.scope,req.params.number))}
export async function POST(req:AuthenticatedMedusaRequest,res:MedusaResponse){res.json(await updateInvoiceContact(req.scope,await invoiceRecord(req.params.number),req.body,req.auth_context.actor_id))}
