import { paymentAlert } from '../../lib/payment-alerts'
import type { Connection, Row } from '../customization/store'
import { businessEnvironment } from './environment'
import { sha256 } from './security'
import { minorUnits } from './money-amount'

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

const oceanEvents = new Set(['refund','dispute','chargeback','reversal','charge_back'])
export const isPayPalAdjustment = (event: Row) => paypalException(event?.event_type)
export const isOceanAdjustment = (fields: Row) => typeof fields?.notice_type==='string' && oceanEvents.has(fields.notice_type.toLowerCase())

// Only called after provider verification. Keep the notice distinct from
// settled cash: a dispute, reversal, pending refund or duplicate delivery
// must never debit a balance, clear a reservation or authorize fulfillment.
export async function recordExternalNotice(db:Connection, family:'paypal'|'ocean', data:Row, session?:string) {
  const env = businessEnvironment()
  const paypal = family === 'paypal'
  if (!(paypal ? isPayPalAdjustment(data) : isOceanAdjustment(data))) throw new Error('Unexpected notice')
  const resource = data.resource ?? {}
  const dispute = paypal && data.event_type.startsWith('CUSTOMER.DISPUTE.')
  const refund = paypal && data.event_type === 'PAYMENT.CAPTURE.REFUNDED'
  const text = (value:unknown) => typeof value==='string' && value.length<=160 ? value : null
  // Ocean's notice_type and refund-specific fields are outside RESPONSE_FIELDS.
  // Treat the label as a routing hint only. Do not infer a refund amount
  // from the signed original order total or store unsigned identifiers.
  const eventId = paypal ? text(data.id) : text(data.signValue)?.toLowerCase()
  if (!eventId) throw new Error('Missing notice identity')
  const amount = dispute ? resource.dispute_amount : resource.amount
  let minor: string | null = null
  if (paypal && amount?.value && amount.currency_code==='USD') {
    try { minor = minorUnits(amount.value).toString() } catch { /* review without a usable amount */ }
  }
  const capture = paypal ? paypalEventCapture(data) : data.payment_id
  const payload = { family, event:paypal ? data.event_type : 'ocean.'+String(data.notice_type).toLowerCase(),
    capture:text(capture), refund:refund ? text(resource.id) : null, dispute:dispute ? text(resource.dispute_id) : null,
    reference:text(paypal ? resource.custom_id : data.order_number), amount_minor:minor,
    currency:minor ? 'usd' : null, status:text(paypal ? resource.status : data.payment_status),
    event_id:paypal ? eventId : null,
    ...(paypal && {env,session,id:eventId,resource:text(resource.dispute_id ?? resource.id)}) }
  const id = sha256(JSON.stringify([env,family,eventId]))
  // Reuse the pre-existing PayPal key so redelivery after rollout cannot alert twice.
  const key = paypal ? 'paypal-exception:'+sha256(env+':'+eventId) : 'psp-notice:'+env+':'+id
  const saved = await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
    VALUES ($1,$2,$3,now(),now()) ON CONFLICT (key) WHERE deleted_at IS NULL DO NOTHING RETURNING id`,
    [paypal ? key : 'psp_notice_'+id,key,JSON.stringify(payload)])
  if (paypal && saved.rows.length) paymentAlert(refund?'refunded':dispute?'dispute':'reversed',key,{
    session,channel:'paypal',transaction:capture,ref:payload.resource ?? undefined,event:data.event_type,
    amount:amount?.value,currency:amount?.currency_code,
  })
}
