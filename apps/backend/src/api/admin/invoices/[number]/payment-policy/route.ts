import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { invoiceRecord, invoiceOrder, invoiceStatus, invoiceView } from "../../../../../lib/invoices"
import { requireMutableInvoice, respondToInvoiceMutation } from '../../../../../lib/invoice-mutations'
export async function POST(req: AuthenticatedMedusaRequest<{no_ocean_limit:boolean}>, res: MedusaResponse) {
  if(typeof req.body.no_ocean_limit!=="boolean")throw new MedusaError(MedusaError.Types.INVALID_DATA,"A boolean exemption is required.")
  const initial=await invoiceRecord(req.params.number)
  await respondToInvoiceMutation(res,req.scope.resolve(Modules.LOCKING).execute('invoice-payment:'+initial.payment_collection_id,async()=>{
    const record=await invoiceRecord(req.params.number)
    const order=await invoiceOrder(req.scope,record)
    requireMutableInvoice(invoiceStatus(record,order))
    await req.scope.resolve(Modules.ORDER).updateOrders(order.id,{metadata:{...order.metadata,no_ocean_limit:req.body.no_ocean_limit,ocean_limit_changed_by:req.auth_context.actor_id,ocean_limit_changed_at:new Date().toISOString()}})
    return {invoice:invoiceView(record,await invoiceOrder(req.scope,record),true)}
  },{timeout:30}))
}
