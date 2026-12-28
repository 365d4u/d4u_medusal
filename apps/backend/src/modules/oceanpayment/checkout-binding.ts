import { decimal, equal, seal } from '../payment-shared/security'
import { installmentProvider } from './installments'

type RecordData = Record<string, any>

export function oceanCheckoutMethod(provider:string) {
  return installmentProvider(provider)?.method ?? (provider==='pp_oceanpayment-applepay_oceanpayment' ? 'ApplePay' :
    provider==='pp_oceanpayment_oceanpayment' ? 'Credit Card' : undefined)
}

// Medusa can remove the session while recalculating a cart. Validate the
// original seal before filling legacy omissions from the server-owned attempt.
// Never borrow the current collection's session, terminal or config revision.
export function checkoutOceanData(attempt:RecordData, data:RecordData | undefined, secret:string) {
  const b=data?.binding
  const method=oceanCheckoutMethod(attempt.provider_id)
  const id=attempt.payment_session_id
  if (!method || !id || !b || !secret || !equal(String(data?.seal || ''),seal(b,secret)) ||
      (!b.session_id && !b.payment_session_id && !b.attempt_ref) ||
      (b.session_id && b.session_id!==id) || (b.payment_session_id && b.payment_session_id!==id) ||
      (b.attempt_ref && b.attempt_ref!==attempt.attempt_ref) ||
      (b.method && b.method!==method) || (b.amount && b.amount!==decimal(attempt.amount_major)) ||
      (b.currency && b.currency!==attempt.currency_code.toUpperCase()) ||
      (installmentProvider(attempt.provider_id) && !b.trade_id)) return
  const binding={...b,method,session_id:id,attempt_ref:attempt.attempt_ref,
    amount:decimal(attempt.amount_major),currency:attempt.currency_code.toUpperCase(),
    order_number:b.order_number || b.ocean_order_number || b.session_id || id}
  return {binding,seal:seal(binding,secret)}
}
