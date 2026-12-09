import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { processPaymentWorkflow } from "@medusajs/medusa/core-flows"
import { XMLParser } from "fast-xml-parser"
import { customIntentNumber, customPaymentWebhook } from '../../../lib/custom-payment-webhooks'
import { invoiceForSession,completeInvoicePayment } from "../../../lib/invoices"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  try {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from("")
    const text = raw.toString("utf8")
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) return res.status(400).send("invalid-xml")
    const data: any = text.trim().startsWith("<") ? new XMLParser({ parseTagValue: false, trimValues: false }).parse(text).response : text.trim().startsWith("{") ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text))
    if (customIntentNumber(data?.order_number)) return customPaymentWebhook(req, res, 'ocean', data.order_number, data)
    const provider = data.methods === "ApplePay" ? "oceanpayment-applepay_oceanpayment" : "oceanpayment_oceanpayment"
    const service = req.scope.resolve(Modules.PAYMENT)
    const action = await service.getWebhookActionAndData({ provider, payload: { data, rawData: raw, headers: req.headers } })
    if (action.action === "captured" && action.data?.session_id){
      const invoice=await invoiceForSession(req.scope,action.data.session_id)
      if(invoice)await completeInvoicePayment(req.scope,invoice)
      else await processPaymentWorkflow(req.scope).run({ input: action })
    }
    return res.type("text/plain").send("receive-ok")
  } catch {
    return res.status(400).send("notification-rejected")
  }
}
