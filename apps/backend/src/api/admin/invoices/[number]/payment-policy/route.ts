import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { invoiceRecord, invoiceOrder, invoiceView } from "../../../../../lib/invoices"
import { canPayInvoice } from '../../../../../lib/invoice-payment-status'
export async function POST(req: AuthenticatedMedusaRequest<{no_ocean_limit:boolean}>, res: MedusaResponse) {
  if(typeof req.body.no_ocean_limit!=="boolean")throw new MedusaError(MedusaError.Types.INVALID_DATA,"A boolean exemption is required.")
  const record=await invoiceRecord(req.params.number)
  const invoice=await req.scope.resolve(Modules.LOCKING).execute('invoice-payment:'+record.payment_collection_id,async()=>{
    const order=await invoiceOrder(req.scope,record)
    if(!canPayInvoice(invoiceView(record,order).status))throw new MedusaError(MedusaError.Types.INVALID_DATA,"Only unpaid invoices can be changed.")
    await req.scope.resolve(Modules.ORDER).updateOrders(order.id,{metadata:{...order.metadata,no_ocean_limit:req.body.no_ocean_limit,ocean_limit_changed_by:req.auth_context.actor_id,ocean_limit_changed_at:new Date().toISOString()}})
    return invoiceView(record,await invoiceOrder(req.scope,record),true)
  },{timeout:30})
  res.json({invoice})
}
