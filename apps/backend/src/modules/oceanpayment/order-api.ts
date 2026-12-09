import { XMLParser } from 'fast-xml-parser'
import { equal, sha256 } from '../payment-shared/security'

// Oceanpayment Order Management API uses different signed field sequences from checkout.
type Fields = Record<string, string>
const operations = {
  'check/normal': {
    request: ['order_number'],
    response: ['order_number','order_currency','order_amount','order_sourceUrl','payment_id','payment_results','payment_dateTime','auth_status'],
  },
  applyRefund: {
    request: ['payment_id','refund_number','refund_type','refund_amount','refund_description'],
    response: ['payment_id','refund_id','refund_number','refund_results','refund_description'],
  },
  queryRefund: {
    request: ['refund_id','refund_number'],
    response: ['refund_id','refund_number','refund_check','refund_description'],
  },
}
export async function oceanOrderRequest(operation: keyof typeof operations, fields: Fields,
  credentials: { account: string; terminal: string; code: string }, production: boolean, transport: typeof fetch, timeout: number): Promise<Fields> {
  const signature = (data: Fields, keys: string[]) =>
    sha256(['account','terminal', ...keys].map(key => data[key] ?? '').join('') + credentials.code)
  const request = { ...fields, account: credentials.account, terminal: credentials.terminal }
  const host = production ? 'https://query.oceanpayment.com' : 'https://test-query.oceanpayment.com'
  const response = await transport(host + '/service/' + operation, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/xml' },
    body: new URLSearchParams({ ...request, signValue: signature(request, operations[operation].request) }) })
  if (!response.ok) throw new Error('Oceanpayment request failed')
  const xml = await response.text()
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Invalid Oceanpayment response')
  const parsed = new XMLParser({ parseTagValue: false, trimValues: false }).parse(xml).response
  const row = operation === 'check/normal' ? parsed?.paymentInfo : parsed
  if (!row || row.account !== credentials.account || row.terminal !== credentials.terminal ||
      !/^[0-9a-f]{64}$/i.test(row.signValue) || !equal(row.signValue.toLowerCase(), signature(row, operations[operation].response)))
    throw new Error('Unverified Oceanpayment response')
  return row
}
