import { equal, sha256 } from "../payment-shared/security"
import { XMLParser, XMLValidator } from 'fast-xml-parser'

export function oceanXml(xml:string) {
  if (!xml || Buffer.byteLength(xml)>65536 || /<!DOCTYPE|<!ENTITY|\0/i.test(xml) || XMLValidator.validate(xml)!==true)
    throw new Error('Invalid Oceanpayment XML')
  const parsed = new XMLParser({parseTagValue:false,trimValues:false,ignoreDeclaration:true}).parse(xml)
  const fields = Object.values(parsed)[0]
  if (Object.keys(parsed).length!==1 || !fields || typeof fields!=='object' || Array.isArray(fields) ||
      Object.values(fields).some(v=>typeof v!=='string')) throw new Error('Invalid Oceanpayment field')
  return fields as Record<string,string>
}

export const REQUEST_FIELDS = ["account", "terminal", "order_number", "order_currency", "order_amount", "billing_firstName", "billing_lastName", "billing_email"]
export const RESPONSE_FIELDS = ["account", "terminal", "order_number", "order_currency", "order_amount", "order_notes", "card_number", "payment_id", "payment_authType", "payment_status", "payment_details", "payment_risk"]
export function hasOceanCredentials(account: unknown, terminal: unknown, code: unknown) {
  return [account,terminal,code].every(value => typeof value === 'string' && value.trim())
}
export function signRequest(fields: Record<string, unknown>, secureCode: string) {
  if (!hasOceanCredentials(fields.account, fields.terminal, secureCode)) throw new Error('Oceanpayment terminal credentials are incomplete')
  return sha256(REQUEST_FIELDS.map(key => String(fields[key] ?? "")).join("") + secureCode)
}
export function signOceanHostedRequest(fields: Record<string, string>, secureCode: string) {
  if (!hasOceanCredentials(fields.account, fields.terminal, secureCode)) throw new Error('Oceanpayment terminal credentials are incomplete')
  if (!fields.backUrl) throw new Error('Oceanpayment Hosted Checkout requires a return URL')
  return sha256(fields.account + fields.terminal + fields.backUrl + fields.order_number + fields.order_currency +
    fields.order_amount + fields.billing_firstName + fields.billing_lastName + fields.billing_email + secureCode)
}
export function verifyNotificationSignature(fields: Record<string, unknown>, account: string, terminal: string, secureCode: string) {
  if (!hasOceanCredentials(account, terminal, secureCode)) throw new Error('Oceanpayment terminal credentials are incomplete')
  if (String(fields.account) !== account || String(fields.terminal) !== terminal || !fields.order_number) throw new Error("Unknown Oceanpayment account, terminal or transaction")
  const actual = String(fields.signValue || "").toLowerCase()
  const expected = sha256(RESPONSE_FIELDS.map(key => String(fields[key] ?? "")).join("") + secureCode)
  if (!/^[a-f0-9]{64}$/.test(actual) || !equal(expected, actual)) throw new Error("Invalid Oceanpayment signature")
}

export function verifyNotification(fields: Record<string, unknown>, account: string, terminal: string, secureCode: string) {
  verifyNotificationSignature(fields, account, terminal, secureCode)
  if (!fields.payment_id) throw new Error("Missing Oceanpayment transaction")
  if (!["-1", "0", "1"].includes(String(fields.payment_status))) throw new Error("Unsupported Oceanpayment status")
}
