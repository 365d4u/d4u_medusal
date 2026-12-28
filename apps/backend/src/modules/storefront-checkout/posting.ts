import { checkoutOceanData } from '../oceanpayment/checkout-binding'
import { businessEnvironment } from '../payment-shared/environment'
import { database, decimal, equal, seal } from '../payment-shared/security'

// Medusa deletes the previous session on switch. A late winning receipt
// needs a local session to post the original debit. This path never calls a PSP.
export async function postingEvidence(url:string,secret:string,provider:string,data:Record<string,unknown>,
  amount?:unknown,currency?:string) {
  const proof=data.posting as Record<string,string>
  if (!proof?.attempt_ref || !equal(String(data.posting_proof ?? ''),seal(proof,secret)))
    throw new Error('Invalid checkout posting proof')
  const {rows:[row]}=await database(url).query(`SELECT a.gateway_binding,a.amount_major,a.currency_code,a.payment_session_id,a.attempt_ref,a.provider_id,
      e.psp_transaction_id,e.gateway_family,s.id
    FROM d4u_storefront_checkout_attempt a
    JOIN payment_session s ON s.provider_id=a.provider_id
      AND (s.payment_collection_id=a.payment_collection_id OR (EXISTS (SELECT 1 FROM cart_payment_collection c
        WHERE c.cart_id=a.cart_id AND c.payment_collection_id=s.payment_collection_id AND c.deleted_at IS NULL)
        AND a.provider_id LIKE 'pp_oceanpayment%'))
      AND s.deleted_at IS NULL AND s.amount=a.amount_major::numeric AND lower(s.currency_code)=lower(a.currency_code)
    JOIN d4u_payment_gateway_evidence e ON e.business_env=$1 AND e.session_id=a.payment_session_id
      AND e.target_type='storefront_checkout' AND e.target_ref=a.cart_id AND e.allocation_status='allocated'
      AND e.amount_minor=a.amount_major::numeric*100 AND e.currency_code=lower(a.currency_code)
    WHERE a.attempt_ref=$2 AND a.payment_session_id=$3 AND a.provider_id=$4 AND s.id=$5
      AND a.deleted_at IS NULL AND a.state IN ('captured_order_pending','completed')`,
    [businessEnvironment(),proof.attempt_ref,proof.session_id,provider,data.session_id])
  const original=row?.gateway_family==='ocean' ? checkoutOceanData(row,row.gateway_binding,secret) : row?.gateway_binding
  if (!original?.binding || !equal(original.seal,seal(original.binding,secret)) ||
      original.binding.session_id!==proof.session_id || original.binding.attempt_ref!==proof.attempt_ref ||
      row.gateway_family!==(provider==='pp_paypal_paypal'?'paypal':'ocean') ||
      (amount!==undefined && (decimal(amount)!==row.amount_major || currency?.toLowerCase()!==row.currency_code)))
    throw new Error('Checkout posting evidence unavailable')
  return {...original,session_id:row.id,posting:proof,posting_proof:data.posting_proof,
    [row.gateway_family==='paypal'?'capture_id':'ocean_payment_id']:row.psp_transaction_id}
}
