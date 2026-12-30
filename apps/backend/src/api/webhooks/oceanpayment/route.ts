import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { oceanReference, unifiedWebhook } from '../../../modules/unified-payment/webhooks'
import { oceanXml } from '../../../modules/oceanpayment/protocol'
import { customIntentNumber, customPaymentWebhook } from '../../../lib/custom-payment-webhooks'
import { consumeNativeNotice } from '../../../lib/native-payment-webhooks'
import { plans } from '../../../modules/oceanpayment/installments'

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from("")
  let data: Record<string, string>
  try {
    const text = raw.toString("utf8")
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) return res.status(400).send("invalid-xml")
    data = text.trim().startsWith("<") ? oceanXml(text) : text.trim().startsWith("{") ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text))
    if (!data || typeof data!=='object' || Array.isArray(data) || !data.order_number ||
        Object.values(data).some(value=>!['string','number'].includes(typeof value))) return res.status(400).send('invalid-fields')
  } catch {
    return res.status(400).send('notification-rejected')
  }
  try {
    const unified = await oceanReference(data.order_number)
    if (unified) return unifiedWebhook(req,res,'ocean',unified,data)
    if (customIntentNumber(data?.order_number)) return customPaymentWebhook(req, res, 'ocean', data.order_number, data)
    const method = String(data.methods || '').toLowerCase()
    const plan = plans.find(p=>p.method.toLowerCase()===method)
    const provider = plan?.id.slice(3) ?? (method==='applepay' ? "oceanpayment-applepay_oceanpayment" : "oceanpayment_oceanpayment")
    await consumeNativeNotice(req,provider,data,raw)
    return res.type("text/plain").send("receive-ok")
  } catch (error) {
    if (error instanceof Error &&
        /^(Invalid Oceanpayment (XML|field|signature)|Unknown Oceanpayment account|Missing Oceanpayment transaction|Unsupported Oceanpayment status|Invalid payment (amount|session binding)|Payment does not match the saved session|Invalid merchant order number|Unknown merchant order number|Session mismatch|Receipt does not match|Installment transaction mismatch)/.test(error.message))
      return res.status(400).send("notification-rejected")
    console.warn(JSON.stringify({event:'ocean_webhook_retry'}))
    return res.status(500).send('confirmation-unavailable')
  }
}
