import { createHmac } from 'node:crypto'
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

// Storage and network verification are deliberately separate. A gateway
// notification must always pass its original signature before projection.
const receiptKeys=[...RESPONSE_FIELDS,'signValue','methods','notice_type','response_type']
const queryKeys=['account','terminal','order_number','order_currency','order_amount','order_sourceUrl',
  'payment_id','payment_results','payment_dateTime','payment_debitTime','auth_status','signValue']
function select(input:Record<string,unknown>,keys:string[]) {
  return Object.fromEntries(keys.filter(k=>typeof input[k]==='string' || typeof input[k]==='number').map(k=>[k,input[k]]))
}
function receiptProof(fields:Record<string,unknown>,code:string) {
  return createHmac('sha256',code).update('ocean-verified-receipt-v1:')
    .update(JSON.stringify(receiptKeys.map(k=>fields[k] ?? null))).digest('hex')
}
export function minimalOceanReceipt(input:Record<string,any>, verifiedCode?:string) {
  const row=select(input,receiptKeys)
  if (verifiedCode) {
    // The provider signs the exact card representation. Seal the redacted
    // projection locally whenever it can no longer replay that byte sequence.
    if (row.card_number) row.card_number=String(row.card_number).replace(/\D/g,'').slice(-4)
    for (const key of ['order_notes','payment_details','payment_risk']) {
      if (row[key]) row[key]=String(row[key]).replace(/(?:\d[ -]?){13,19}/g,'[redacted]')
    }
    if (row.order_notes) delete row.order_notes
    if (RESPONSE_FIELDS.some(k=>row[k]!==input[k])) row.verified_projection=receiptProof(row,verifiedCode)
  } else {
    if (row.card_number) row.card_number=String(row.card_number).replace(/\D/g,'').slice(-4)
    if (input.query_evidence) row.query_evidence=select(input.query_evidence,queryKeys)
    if (input.query_closed===true) row.query_closed=true
  }
  return row
}

export function verifyStoredNotification(fields:Record<string,unknown>,account:string,terminal:string,code:string) {
  if (!fields.verified_projection) return verifyNotification(fields,account,terminal,code)
  if (!hasOceanCredentials(account,terminal,code) || String(fields.account)!==account || String(fields.terminal)!==terminal ||
      !fields.order_number || !fields.payment_id || !['-1','0','1'].includes(String(fields.payment_status)) ||
      !/^[a-f0-9]{64}$/.test(String(fields.verified_projection)) ||
      !equal(String(fields.verified_projection),receiptProof(fields,code)))
    throw new Error('Invalid Oceanpayment receipt proof')
}
