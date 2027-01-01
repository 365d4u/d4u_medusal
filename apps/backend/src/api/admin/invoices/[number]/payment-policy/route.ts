import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { accountDatabase } from "../../../../../modules/customer-account/database"
import { database } from "../../../../../modules/payment-shared/security"
import { InvoicePgError, isD4uInvoiceRecord, updateD4uInvoicePaymentPolicyPg } from "../../../../../lib/invoice-pg"
import { invoiceStaffWrite, invoiceRecord, invoiceOrder, invoiceStatus, invoiceView } from "../../../../../lib/invoices"
import { requireMutableInvoice, respondToInvoiceMutation } from '../../../../../lib/invoice-mutations'
export async function POST(req: AuthenticatedMedusaRequest<{no_ocean_limit:boolean}>, res: MedusaResponse) {
  if(typeof req.body.no_ocean_limit!=="boolean")throw new MedusaError(MedusaError.Types.INVALID_DATA,"A boolean exemption is required.")
  const initial=await invoiceRecord(req.params.number)
  await respondToInvoiceMutation(res,invoiceStaffWrite(req.scope,initial,async record=>{
    const order=await invoiceOrder(req.scope,record)
    requireMutableInvoice(invoiceStatus(record,order))
    if (isD4uInvoiceRecord(record)) {
      let updated: any
      try {
        updated = await accountDatabase(database(process.env.DATABASE_URL!)).run(w => w.transaction(tx =>
          updateD4uInvoicePaymentPolicyPg(tx, record, req.body.no_ocean_limit, req.auth_context.actor_id)
        ))
      } catch (error) {
        if (error instanceof InvoicePgError) throw new MedusaError(MedusaError.Types.CONFLICT, error.message, error.code)
        throw error
      }
      return { invoice: invoiceView(updated, await invoiceOrder(req.scope, updated), true) }
    }
    await req.scope.resolve(Modules.ORDER).updateOrders(order.id,{metadata:{...order.metadata,no_ocean_limit:req.body.no_ocean_limit,ocean_limit_changed_by:req.auth_context.actor_id,ocean_limit_changed_at:new Date().toISOString()}})
    return {invoice:invoiceView(record,await invoiceOrder(req.scope,record),true)}
  }))
}
