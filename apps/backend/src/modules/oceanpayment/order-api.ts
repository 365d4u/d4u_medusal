import { gatewayFetch, gatewayRead } from '../payment-shared/gateway-budget'
import { denyAutomaticRefund } from '../payment-shared/refund-guard'
import { oceanFinality } from '../payment-shared/ocean-finality'
import { CustomizationError } from '../customization/store'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { hasOceanCredentials } from './protocol'
import { decimal, equal, sha256 } from '../payment-shared/security'

// Oceanpayment Order Management API uses different signed field sequences from checkout.
// Request-local diagnostics. Never retain response XML, credentials or identifiers.
export type InspectTrace = {
  environment?: 'sandbox'|'production'
  stage:'configuration'|'notification'|'paypal'|'binding'|'check/normal'|'http'|'read'|'xml'|'signature'|'order_number'|'result'|'close'
  httpStatus?:number
  upstreamCode?:string
  hasPaymentId?:boolean
  onTradeObserved?:()=>void
}
type Fields = Record<string, string>
const operations = {
  'check/normal': {
    request: ['order_number'],
    response: ['order_number','order_currency','order_amount','order_sourceUrl','payment_id','payment_results','payment_dateTime','auth_status'],
  },
  queryRefund: {
    request: ['refund_id','refund_number'],
    response: ['refund_id','refund_number','refund_check','refund_description'],
  },
}
type Credentials = { account: string; terminal: string; code: string }
export function verifyOceanQuery(row:Fields, credentials:Credentials) {
  const expected=sha256(['account','terminal',...operations['check/normal'].response].map(k=>row[k]??'').join('')+credentials.code)
  if (['signValue',...operations['check/normal'].response].some(key=>row[key]!==undefined && typeof row[key]!=='string') ||
      row.account!==credentials.account || row.terminal!==credentials.terminal ||
      !/^[0-9a-f]{64}$/i.test(row.signValue) || !equal(row.signValue.toLowerCase(),expected))
    throw new Error('Unverified Oceanpayment query')
}

// Only for rows verified by oceanOrderRequest, including the exact merchant
// order number. 14 with an issued trade still needs a confirmed close.
// https://dev.oceanpayment.com/docs/response-code/order/
export function signedOceanAbsence(rows:Fields[], currency:string, amount:string) {
  const [row]=rows
  if (rows.length!==1 || row.payment_id || (row.auth_status && row.auth_status!=='0')) return false
  if (row.payment_results==='2') return true // no order, so no amount is required
  return row.payment_results==='14' && (!row.order_currency || row.order_currency===currency) &&
    (!row.order_amount || decimal(row.order_amount)===amount)
}

// 17 means Oceanpayment blocked the request at the payment interface (including
// 2xxxx validation/risk rejections). Oceanpayment may still assign a payment_id
// and may omit order_currency/order_amount. Only treat as terminal declined
// after signature and order_number verification when no authorization exists.
export function signedOceanInterfaceBlocked(row:Fields, currency?:string, amount?:string) {
  if (row.payment_results!=='17' || (row.auth_status && row.auth_status!=='0')) return false
  if (currency && row.order_currency && row.order_currency!==currency) return false
  if (amount && row.order_amount) {
    try { if (decimal(row.order_amount)!==amount) return false }
    catch { return false }
  }
  return true
}

function queryCode(value:unknown) {
  return typeof value==='string' && /^(?:-1|[0-9]|1[0-7]|999)$/.test(value) ? value : undefined
}

async function boundedXml(response:Response) {
  const reader=response.body?.getReader()
  if (!reader) throw new Error('Missing Oceanpayment response')
  const chunks:Buffer[]=[]
  let size=0
  for (;;) {
    const {done,value}=await gatewayRead('ocean',reader.read())
    if (done) return Buffer.concat(chunks).toString('utf8')
    if ((size+=value.byteLength)>65536) {
      await reader.cancel()
      throw new Error('Oversized Oceanpayment response')
    }
    chunks.push(Buffer.from(value))
  }
}

type ExpectedPayment = { amount: string; currency: string }
type RequestArgs = [fields: Fields, credentials: Credentials, production: boolean, transport: typeof fetch, timeout: number,
  distinguishDecline?: boolean, expected?: ExpectedPayment]
export function oceanOrderRequest(operation: 'check/normal', ...args: RequestArgs): Promise<Fields | null>
export function oceanOrderRequest(operation: 'check/normal', fields: Fields, credentials: Credentials, production: boolean,
  transport: typeof fetch, timeout: number, mode: 'cancellation' | 'card-recovery', expected?:undefined, trace?:InspectTrace): Promise<Fields[]>
export function oceanOrderRequest(operation: 'applyRefund' | 'queryRefund', ...args: RequestArgs): Promise<Fields>
export async function oceanOrderRequest(operation: keyof typeof operations | 'applyRefund', fields: Fields,
  credentials: Credentials, production: boolean, transport: typeof fetch, timeout: number, distinguishDecline: boolean | 'cancellation' | 'card-recovery' = false,
  expected?: ExpectedPayment, trace?:InspectTrace): Promise<Fields | Fields[] | null> {
  // These are the only read operations, even though both use HTTP POST.
  if (operation !== 'check/normal' && operation !== 'queryRefund') denyAutomaticRefund()
  if (!hasOceanCredentials(credentials.account, credentials.terminal, credentials.code)) throw new Error('Oceanpayment terminal credentials are incomplete')
  const signature = (data: Fields, keys: string[]) =>
    sha256(['account','terminal', ...keys].map(key => data[key] ?? '').join('') + credentials.code)
  const request = { ...fields, account: credentials.account, terminal: credentials.terminal }
  const host = production ? 'https://query.oceanpayment.com' : 'https://test-query.oceanpayment.com'
  if (trace) trace.stage='check/normal'
  const response = await gatewayFetch('ocean',transport,host + '/service/' + operation, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/xml' },
    body: new URLSearchParams({ ...request, signValue: signature(request, operations[operation].request) }) })
  if (trace) {
    trace.httpStatus=response.status
    trace.stage=response.ok?'read':'http'
  }
  if (!response.ok) throw new Error('Oceanpayment request failed')
  const xml = await boundedXml(response)
  if (trace) trace.stage='xml'
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error('Invalid Oceanpayment response')
  const document = new XMLParser({ parseTagValue:false, trimValues:false, ignoreDeclaration:true }).parse(xml)
  const parsed = document.response
  const verify = (row: Fields) => {
    if (!row || row.account !== credentials.account || row.terminal !== credentials.terminal ||
        !/^[0-9a-f]{64}$/i.test(row.signValue) || !equal(row.signValue.toLowerCase(), signature(row, operations[operation].response)))
      throw new Error('Unverified Oceanpayment response')
  }
  if (operation !== 'check/normal') { verify(parsed); return parsed }
  if (Object.keys(document).length!==1 || Array.isArray(parsed)) throw new Error('Invalid Oceanpayment envelope')
  // Some error responses have no paymentInfo wrapper. Only consider an
  // explicit absence or API rejection, subject to full signature and order checks.
  const flat=(distinguishDecline==='card-recovery' || distinguishDecline==='cancellation') &&
    parsed?.paymentInfo===undefined && ['2','17'].includes(parsed?.payment_results)
  const info=flat ? parsed : parsed?.paymentInfo
  if (trace && !info) trace.upstreamCode=queryCode(parsed?.payment_results??parsed?.error_code)
  if (distinguishDecline === 'card-recovery' && (parsed === '' || (parsed && typeof parsed === 'object' && !info))) return []
  if (parsed === '' || parsed?.paymentInfo === '') return distinguishDecline === 'cancellation' ? [] : null
  if (parsed && typeof parsed === 'object' && !info)
    throw new CustomizationError(409, 'PAYMENT_PENDING', 'Awaiting gateway confirmation')
  if (!parsed || !info) throw new Error('Invalid Oceanpayment order response')
  const rows: Fields[] = Array.isArray(info) ? info : [info]
  for (const row of rows) {
    if (trace) {
      trace.stage='signature'
      trace.upstreamCode=queryCode(row?.payment_results)
      trace.hasPaymentId=!!row?.payment_id
    }
    try {
      verifyOceanQuery(row,credentials)
      // Preserve positive evidence even if subsequent amount/session checks fail.
      if (row.payment_id || row.payment_results==='1' || (row.auth_status && row.auth_status!=='0'))
        trace?.onTradeObserved?.()
      // A decline retires the embedded attempt. Bind every transaction before
      // deciding finality. A signed "no such order" carries no funds or amount.
      if (expected && !(row.payment_results === '2' && !row.payment_id) &&
          !signedOceanInterfaceBlocked(row, expected.currency, expected.amount) &&
          (row.order_currency !== expected.currency || decimal(row.order_amount) !== expected.amount))
        throw new Error('Payment mismatch')
    } catch (error) {
      if (!expected) throw error
      throw new CustomizationError(422, 'UNVERIFIED_PAYMENT', 'Gateway verification failed')
    }
    if (trace) trace.stage='order_number'
    if (row.order_number !== fields.order_number)
      throw new CustomizationError(422, 'UNVERIFIED_PAYMENT', 'Gateway order differs from the requested order')
  }
  if (trace) trace.stage='result'
  if (distinguishDecline === 'cancellation' || distinguishDecline === 'card-recovery') return rows
  const sales = rows.filter(row => oceanFinality('query',row) === 'captured')
  if (new Set(sales.map(row => row.payment_id)).size > 1)
    throw new CustomizationError(422, 'UNVERIFIED_PAYMENT', 'Ambiguous gateway captures')
  if (sales.length) return sales[0]
  if (rows.every(row => oceanFinality('query',row) === 'declined')) {
    if (distinguishDecline) throw new CustomizationError(409, 'PAYMENT_FAILED', 'Provider declined the payment')
    return null
  }
  throw new CustomizationError(409, 'PAYMENT_PENDING', 'Awaiting gateway confirmation')
}
