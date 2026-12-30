import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { CustomizationError, type Connection, type Row } from '../customization/store'
import { businessEnvironment } from '../payment-shared/environment'
import { paypalEventCapture, paypalException } from '../payment-shared/external-notices'
import { database } from '../payment-shared/security'
import { paymentCore } from './runtime'
import { PaymentError } from './types'
import { unifiedPayPalReference, unifiedReference } from './reference'
export { unifiedReference } from './reference'

// Only picks the verifier. No callback body is trusted before verification.
export async function oceanReference(no:unknown,db?:Connection) {
  if (typeof no!=='string' || !no.trim() || no.length>64) return
  if (unifiedReference(no)) return no
  if (!db && !process.env.DATABASE_URL) return
  try {
    const {rows}=await (db??database(process.env.DATABASE_URL!)).query(
      `SELECT intent_no FROM d4u_payment_intent
       WHERE business_env=$1 AND channel<>'paypal' AND (gateway_order_no=$2 OR intent_no=$2) LIMIT 2`,
      [businessEnvironment(),no])
    if (rows.length>1) throw new PaymentError('AMBIGUOUS_REFERENCE')
    return rows[0]?.intent_no as string|undefined
  } catch (error) {
    // A rolling migration must not interrupt legacy notifications.
    const code=(error as {code?:string})?.code
    if (code==='42P01' || code==='42703') return
    throw error
  }
}

export async function paypalReference(event:Row,db?:Connection) {
  const r=event?.resource,approval=event?.event_type==='CHECKOUT.ORDER.APPROVED'
  const no=unifiedPayPalReference(r)
  if (no) return no
  if (!approval && !paypalException(event?.event_type) &&
      !/^PAYMENT\.CAPTURE\.(COMPLETED|PENDING|DENIED|DECLINED)$/.test(event?.event_type)) return
  const order=approval?r?.id:r?.supplementary_data?.related_ids?.order_id
  const tx=paypalEventCapture(event)??(!approval?r?.id:undefined)
  if (!order && !tx) return
  try {
    const {rows}=await (db??database(process.env.DATABASE_URL!)).query(`SELECT intent_no FROM d4u_payment_intent
      WHERE business_env=$1 AND channel='paypal' AND (provider_session_id=$2 OR provider_payment_id=$3) LIMIT 2`,
      [businessEnvironment(),order??null,tx??null])
    if (rows.length>1) throw new PaymentError('AMBIGUOUS_REFERENCE')
    return rows[0]?.intent_no as string|undefined
  } catch (error) {
    // A rolling migration must not interrupt legacy notifications.
    if ((error as {code?:string})?.code==='42P01') return
    throw error
  }
}
export async function unifiedWebhook(req:MedusaRequest,res:MedusaResponse,family:'ocean'|'paypal',no:string,body:Row) {
  const ocean=family==='ocean'
  try {
    const core=paymentCore(req.scope)
    const notice={body,headers:req.headers,raw:ocean?req.body as Buffer:req.rawBody}
    if (ocean) await core.handleOceanWebhook(notice)
    else await core.handlePayPalWebhook(no,notice)
    return res.type('text/plain').send(ocean?'receive-ok':'OK')
  } catch (e) {
    if ((e instanceof CustomizationError && e.code==='UNVERIFIED_PAYMENT') || (e instanceof PaymentError && e.status===404))
      return res.status(ocean?400:422).send('notification-rejected')
    return res.status(ocean?500:503).send('confirmation-unavailable')
  }
}
