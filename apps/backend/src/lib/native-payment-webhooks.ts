import { paymentAlert } from './payment-alerts'
import type { MedusaRequest } from '@medusajs/framework/http'
import { Modules } from '@medusajs/framework/utils'
import { processPaymentWorkflow } from '@medusajs/medusa/core-flows'
import { completeInvoicePayment, invoiceForSession } from './invoices'

// Do not acknowledge a native capture just because a queue accepted a job.
// Each provider commits its verified evidence before returning the action.
export async function consumeNativeNotice(req: MedusaRequest, provider: string, data: any, rawData: Buffer | string) {
  const service = req.scope.resolve(Modules.PAYMENT)
  const action = await service.getWebhookActionAndData({provider,payload:{data,rawData,headers:req.headers}})
  if (action.action!=='captured' || !action.data?.session_id) return
  const invoice = await invoiceForSession(req.scope,action.data.session_id)
  if (invoice) await completeInvoicePayment(req.scope,invoice)
  else {
    try { await processPaymentWorkflow(req.scope).run({input:action}) }
    catch (error) {
      paymentAlert('captured_order_pending',action.data.session_id,{session:action.data.session_id,channel:provider})
      throw error
    }
  }
}
