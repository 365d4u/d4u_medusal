import { matchesPlanReceipt, plans } from '../oceanpayment/installments'
import { decimal } from './money-amount'

// The query API reports auth_status. In a signed installment notification,
// payment_authType remains the transaction type even after -1 changes to 1.
// https://dev.oceanpayment.com/docs/webhook/payments/checkout/
const saleCodes = { notification: ['0','2'], query: ['0','3'] }
const preauthTypes = ['1','3']
export const KLARNA_PROVIDER = 'pp_oceanpayment-klarna_oceanpayment'

export function isOceanCustomerCancelledDetails(paymentDetails: unknown) {
  if (typeof paymentDetails !== 'string') return false
  const details = paymentDetails.trim()
  if (/^80010\b/.test(details)) return false
  return /^(50008|80101|80005|80103|50009):/.test(details) ||
    (/\b(cancel(?:ed|led|lation)?|abandoned)\b/i.test(details) && !/\bcard\s+cancel/i.test(details))
}

// Presentation only. A verified failed trade stays terminal for settlement and retries.
export function isOceanCustomerCancellation(receipt?: Record<string, unknown>) {
  return receipt?.payment_status === '0' && isOceanCustomerCancelledDetails(receipt.payment_details)
}

// Only evaluate server-verified receipts. Approval lets the buyer finish
// checkout, but must never satisfy a capture, allocation or payout check.
export function installmentApproved(session: string, provider: string, binding?: Record<string,unknown>,
  receipt?: Record<string,unknown>) {
  if (!binding || !plans.some(p=>p.id===provider && p.method===binding.method) || !session || binding.session_id!==session ||
      !receipt || !matchesPlanReceipt(binding,receipt) || receipt.order_number!==(binding.order_number || binding.ocean_order_number || session) ||
      typeof binding.currency!=='string' || receipt.order_currency!==binding.currency ||
      !preauthTypes.includes(String(receipt.payment_authType)) || !['-1','1'].includes(String(receipt.payment_status)) ||
      !/^80000(?::|$)/.test(String(receipt.payment_details))) return false
  try { return decimal(receipt.order_amount)===binding.amount }
  catch { return false }
}

export function isOcean80000Details(paymentDetails: unknown): boolean {
  return typeof paymentDetails === 'string' && /^80000(?::|$)/.test(paymentDetails.trim())
}

export function hasOceanDebitTime(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || /^0000-00-00/.test(trimmed)) return false
  return /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(trimmed)
}

// Oceanpayment check/normal auth_status semantics (official docs + live 201887 verified):
//   0 = non-preauth (normal transaction)
//   1 = Void (preauth voided / cancelled)
//   2 = Pending (preauth awaiting confirmation / clearing, e.g. Klarna/Afterpay 80000)
//   3 = Capture (preauth captured / debited)
export function isOceanPendingPreauthQuery(row?: Record<string, unknown> | null): boolean {
  if (!row) return false
  const auth = row.auth_status === undefined || row.auth_status === null ? '' : String(row.auth_status)
  return auth === '2'
}

export function isOceanVoidedPreauthQuery(row?: Record<string, unknown> | null): boolean {
  if (!row) return false
  const auth = row.auth_status === undefined || row.auth_status === null ? '' : String(row.auth_status)
  const result = row.payment_results === undefined || row.payment_results === null ? '' : String(row.payment_results)
  return auth === '1' &&
    ['1', '0', '15', '-1'].includes(result) &&
    !isOcean80000Details(row.payment_details) &&
    !hasOceanDebitTime(row.payment_debitTime)
}

export function oceanFinality(source: keyof typeof saleCodes, data?: Record<string,unknown> | null,
  binding?: Record<string,unknown> | null) {
  const result = source === 'notification' ? data?.payment_status : data?.payment_results
  const auth = source === 'notification' ? data?.payment_authType : data?.auth_status
  if (source==='notification' && data && binding && binding.session_id && (binding.order_number || binding.ocean_order_number || binding.session_id)===data.order_number &&
      (typeof auth==='string' || typeof auth==='number') && preauthTypes.includes(String(auth)) &&
      matchesPlanReceipt(binding,data)) {
    if (result==='1' || result===1) return 'captured'
    if (result==='0' || result===0) return 'declined'
    return 'pending'
  }
  if (source==='notification' && (auth==='1' || auth===1)) return 'pending'
  if (source === 'query') {
    // Only payment_results='1' with auth_status='0' (normal sale) or '3' (captured preauth) proves capture.
    if ((result === '1' || result === 1) && (typeof auth === 'string' || typeof auth === 'number') &&
        saleCodes.query.includes(String(auth))) return 'captured'
    // auth_status='2' (preauth Pending) and ^80000 details are strong clearing-protection signals:
    // never classify them as declined/cancelled.
    if (isOceanPendingPreauthQuery(data) || isOcean80000Details(data?.payment_details)) return 'pending'
    // auth_status='1' (preauth Void) without valid payment_debitTime or 80000 conflict is terminal voided/declined.
    if (isOceanVoidedPreauthQuery(data)) return 'declined'
    // Contradictory auth_status='1' with a valid payment_debitTime fails closed to pending (never captured, never silently voided).
    if ((auth === '1' || auth === 1) && hasOceanDebitTime(data?.payment_debitTime)) return 'pending'
    if (result === '0' || result === 0) return 'declined'
    if ((result === '17' || result === 17) &&
        (auth === undefined || auth === null || auth === '' || auth === '0' || auth === 0)) return 'declined'
    return 'pending'
  }
  if (result === '0' || result === 0) return 'declined'
  return (result === '1' || result === 1) && (typeof auth === 'string' || typeof auth === 'number') &&
    saleCodes[source].includes(String(auth)) ? 'captured' : 'pending'
}

// Only for previously verified receipts in database projections.
export const boundInstallmentSql = (payload: string, row: string, session: string) => `(
  ${payload}->>'payment_authType' IN ('${preauthTypes.join("','")}')
  AND ${payload}->>'response_type'='1' AND ${payload}->>'notice_type'='transaction'
  AND coalesce(nullif(${row}.data->'binding'->>'order_number',''),nullif(${row}.data->'binding'->>'ocean_order_number',''),${session})=${payload}->>'order_number'
  AND ${row}.data->'binding'->>'session_id'=${session}
  AND nullif(${row}.data->'binding'->>'trade_id','')=${payload}->>'payment_id'
  AND lower(${row}.data->'binding'->>'method')=lower(${payload}->>'methods')
  AND (${row}.provider_id,${row}.data->'binding'->>'method') IN
    (${plans.map(p=>`('${p.id}','${p.method}')`).join(',')}))`

const installmentSql = (payload: string, session: string) => `EXISTS (
  SELECT 1 FROM payment_session bound_plan WHERE bound_plan.id=${session}
  AND ${boundInstallmentSql(payload,'bound_plan','bound_plan.id')})`

export const installmentApprovedSql = (payload: string, row: string) => `(
  ${boundInstallmentSql(payload,row,row+'.id')}
  AND ${payload}->>'payment_status' IN ('-1','1')
  AND split_part(${payload}->>'payment_details',':',1)='80000'
  AND ${payload}->>'order_currency'=${row}.data#>>'{binding,currency}'
  AND CASE WHEN ${payload}->>'order_amount' ~ '^[0-9]{1,12}([.][0-9]{1,2}0{0,30})?$'
    AND ${row}.data#>>'{binding,amount}' ~ '^[0-9]{1,12}([.][0-9]{1,2})?$'
    THEN (${payload}->>'order_amount')::numeric=(${row}.data#>>'{binding,amount}')::numeric
      AND (${payload}->>'order_amount')::numeric>0 ELSE false END)`

export const oceanSaleSql = (payload: string) =>
  `${payload}->>'payment_authType' IN ('${saleCodes.notification.join("','")}')`

export const oceanCapturedSql = (payload: string, session: string) =>
  `(${payload}->>'payment_status'='1' AND (${oceanSaleSql(payload)} OR ${installmentSql(payload,session)}))`

export const oceanDeclinedSql = (payload: string, session: string) =>
  `(${payload}->>'payment_status'='0' AND (${payload}->>'payment_authType' IS DISTINCT FROM '1' OR ${installmentSql(payload,session)}))`
