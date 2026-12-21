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
  if (source==='notification' && data && binding && binding.session_id && (binding.order_number ?? binding.session_id)===data.order_number &&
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
const installmentSql = (payload: string, sessionId: string) => `(
  ${payload}->>'payment_authType' IN ('${preauthTypes.join("','")}')
  AND ${payload}->>'response_type'='1' AND ${payload}->>'notice_type'='transaction'
  AND EXISTS (SELECT 1 FROM payment_session bound_plan
    WHERE bound_plan.id=${sessionId}
      AND coalesce(bound_plan.data->'binding'->>'order_number',bound_plan.id)=${payload}->>'order_number'
      AND bound_plan.data->'binding'->>'session_id'=bound_plan.id
      AND nullif(bound_plan.data->'binding'->>'trade_id','')=${payload}->>'payment_id'
      AND lower(bound_plan.data->'binding'->>'method')=lower(${payload}->>'methods')
      AND (bound_plan.provider_id,bound_plan.data->'binding'->>'method') IN
        (${plans.map(p=>`('${p.id}','${p.method}')`).join(',')})))`

export const oceanCapturedSql = (payload: string, sessionId = `${payload}->>'order_number'`) =>
  `(${payload}->>'payment_status'='1' AND (${payload}->>'payment_authType' IN ('${saleCodes.notification.join("','")}') OR ${installmentSql(payload,sessionId)}))`

export const oceanDeclinedSql = (payload: string, sessionId = `${payload}->>'order_number'`) =>
  `(${payload}->>'payment_status'='0' AND (${payload}->>'payment_authType' IS DISTINCT FROM '1' OR ${installmentSql(payload,sessionId)}))`
