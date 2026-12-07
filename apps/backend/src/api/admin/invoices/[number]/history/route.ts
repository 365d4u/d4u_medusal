import type { AuthenticatedMedusaRequest,MedusaResponse } from '@medusajs/framework/http'
import { invoiceHistory } from '../../../../../lib/invoice-reporting'
import { invoiceRecord } from '../../../../../lib/invoices'
export async function GET(req:AuthenticatedMedusaRequest,res:MedusaResponse){await invoiceRecord(req.params.number);res.setHeader('Cache-Control','private, no-store');res.json(await invoiceHistory(req.params.number,req.query.before))}
