import { paymentAlert } from '../../lib/payment-alerts'
import { businessEnvironment } from '../payment-shared/environment'
import { database, sha256 } from '../payment-shared/security'

export const paypalException = (type: string) =>
  ['PAYMENT.CAPTURE.REFUNDED','PAYMENT.CAPTURE.REVERSED'].includes(type) || /^CUSTOMER\.DISPUTE\./.test(type)

export function paypalEventCapture(event:any):string|undefined {
  const r=event.resource
  const link=Array.isArray(r?.links) && r.links.find(link=>link?.rel==='up')?.href
  const capture=r?.supplementary_data?.related_ids?.capture_id ?? r?.disputed_transactions?.[0]?.seller_transaction_id ??
    (event.event_type==='PAYMENT.CAPTURE.REFUNDED' ? /\/payments\/captures\/([\w-]+)\/?$/.exec(String(link))?.[1] :
      event.event_type==='PAYMENT.CAPTURE.REVERSED' ? r?.id : undefined)
  return typeof capture==='string' && /^[\w-]{1,128}$/.test(capture) ? capture : undefined
}

// Called only after verification against the original merchant. Keep identifiers,
// never the dispute narrative, payer details or the full notification.
export async function recordPaypalException(event: any, url: string, session?: string) {
  if (typeof event.id!=='string' || !event.id || !paypalException(event.event_type)) throw new Error('Invalid PayPal event')
  const r = event.resource
  const env = businessEnvironment()
  const key = 'paypal-exception:'+sha256(env+':'+event.id)
  const capture = paypalEventCapture(event)
  const saved=await database(url).query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
    VALUES($1,$1,$2,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,
    [key,JSON.stringify({env,event:event.event_type,id:event.id,capture,session,resource:r?.dispute_id ?? r?.id})])
  if (saved.rowCount) paymentAlert(event.event_type==='PAYMENT.CAPTURE.REFUNDED'?'refunded':
    event.event_type==='PAYMENT.CAPTURE.REVERSED'?'reversed':'dispute',key,{
      session,channel:'paypal',transaction:capture,ref:r?.dispute_id ?? r?.id,event:event.event_type,
      amount:r?.amount?.value ?? r?.dispute_amount?.value,currency:r?.amount?.currency_code ?? r?.dispute_amount?.currency_code,
    })
}
