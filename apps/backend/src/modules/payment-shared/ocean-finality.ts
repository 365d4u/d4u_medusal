import { matchesPlanReceipt, plans } from '../oceanpayment/installments'

// The query API reports auth_status. In a signed installment notification,
// payment_authType remains the transaction type even after -1 changes to 1.
// https://dev.oceanpayment.com/docs/webhook/payments/checkout/
const saleCodes = { notification: ['0','2'], query: ['0','3'] }
const preauthTypes = ['1','3']
export function oceanFinality(source: keyof typeof saleCodes, data?: Record<string,unknown> | null,
  binding?: Record<string,unknown> | null) {
  const result = source === 'notification' ? data?.payment_status : data?.payment_results
  const auth = source === 'notification' ? data?.payment_authType : data?.auth_status
  if (source==='notification' && data && binding && binding.session_id && (binding.order_number??binding.session_id)===data.order_number &&
      (typeof auth==='string' || typeof auth==='number') && preauthTypes.includes(String(auth)) &&
      matchesPlanReceipt(binding,data)) {
    if (result==='1' || result===1) return 'captured'
    if (result==='0' || result===0) return 'declined'
    return 'pending'
  }
  if (source==='notification' && (auth==='1' || auth===1)) return 'pending'
  if (result === '0' || result === 0) return 'declined'
  return (result === '1' || result === 1) && (typeof auth === 'string' || typeof auth === 'number') &&
    saleCodes[source].includes(String(auth)) ? 'captured' : 'pending'
}

// Only for previously verified receipts in database projections.
export const boundInstallmentSql = (payload: string, row: string, session: string) => `(
  ${payload}->>'payment_authType' IN ('${preauthTypes.join("','")}')
  AND ${payload}->>'response_type'='1' AND ${payload}->>'notice_type'='transaction'
  AND coalesce(${row}.data->'binding'->>'order_number',${session})=${payload}->>'order_number'
  AND ${row}.data->'binding'->>'session_id'=${session}
  AND nullif(${row}.data->'binding'->>'trade_id','')=${payload}->>'payment_id'
  AND lower(${row}.data->'binding'->>'method')=lower(${payload}->>'methods')
  AND (${row}.provider_id,${row}.data->'binding'->>'method') IN
    (${plans.map(p=>`('${p.id}','${p.method}')`).join(',')}))`

const installmentSql = (payload: string, session: string) => `EXISTS (
  SELECT 1 FROM payment_session bound_plan WHERE bound_plan.id=${session}
  AND ${boundInstallmentSql(payload,'bound_plan','bound_plan.id')})`

export const oceanSaleSql = (payload: string) =>
  `${payload}->>'payment_authType' IN ('${saleCodes.notification.join("','")}')`

export const oceanCapturedSql = (payload: string, session: string) =>
  `(${payload}->>'payment_status'='1' AND (${oceanSaleSql(payload)} OR ${installmentSql(payload,session)}))`

export const oceanDeclinedSql = (payload: string, session: string) =>
  `(${payload}->>'payment_status'='0' AND (${payload}->>'payment_authType' IS DISTINCT FROM '1' OR ${installmentSql(payload,session)}))`
