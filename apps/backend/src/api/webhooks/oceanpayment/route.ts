import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { XMLParser } from "fast-xml-parser"
import { customIntentNumber, customPaymentWebhook } from '../../../lib/custom-payment-webhooks'
import { consumeNativeNotice } from '../../../lib/native-payment-webhooks'

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  try {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from("")
    const text = raw.toString("utf8")
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) return res.status(400).send("invalid-xml")
    const data: any = text.trim().startsWith("<") ? new XMLParser({ parseTagValue: false, trimValues: false }).parse(text).response : text.trim().startsWith("{") ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text))
    if (customIntentNumber(data?.order_number)) return customPaymentWebhook(req, res, 'ocean', data.order_number, data)
    const provider = data.methods === "ApplePay" ? "oceanpayment-applepay_oceanpayment" : "oceanpayment_oceanpayment"
    await consumeNativeNotice(req,provider,data,raw)
    return res.type("text/plain").send("receive-ok")
  } catch {
    return res.status(400).send("notification-rejected")
  }
}
