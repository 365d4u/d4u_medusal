import { createHash, randomUUID } from 'node:crypto'
import type { Connection, Row } from '../modules/customization/store'
import { mailEscape } from './mail-escape'

export function notificationTargets(env: NodeJS.ProcessEnv = process.env) {
  const environment = env.BUSINESS_ENVIRONMENT
  if (environment!=='test' && environment!=='production') throw new Error('BUSINESS_ENVIRONMENT must be test or production')
  const hostname = new URL(env.STOREFRONT_URL!).hostname
  if (environment === 'production' && !['medusa.365d4u.com','www.365d4u.com','365d4u.com'].includes(hostname)) throw new Error('Production notifications require the production storefront')
  return { environment, email: environment === 'production' ? 'salted_fish@qq.com' : 'zsc@365d4u.com', queue: environment === 'production' ? 'order_paid' : 'order_paid_test' }
}

export const chinaTime = (value: string | Date) => new Date(new Date(value).getTime()+8*3600000).toISOString().slice(0,19).replace('T',' ')

export function internalPaymentEmail(payload: Row, currency: string, website: string, status: 'paid'|'on_hold') {
  const rows = {...payload,amount:`${payload.amount.toFixed(2)} ${currency.toUpperCase()}`,website}
  const subject = status==='on_hold' ? 'Order On Hold' : 'Order Pay Success'
  const title = status==='on_hold' ? 'Order on hold. Awaiting payment confirmation.' : 'Order payment received'
  const html = Object.entries(rows).map(([key,value]) =>
    `<tr><th align="left">${mailEscape(key)}</th><td>${mailEscape(typeof value==='object'?JSON.stringify(value):value)}</td></tr>`).join('')
  return {subject:`${subject}#${payload.order_no}`,html:`<h2>${title}</h2><table>${html}</table>`}
}

export function notificationKey(environment: string, orderId: string, channel: string) {
  return `paid-notification:${environment}:${orderId}:${channel}`
}

export async function saveInternalNotification(db: Connection, targets: ReturnType<typeof notificationTargets>,
  orderId: string, notice: {channel:'email'|'queue'|'on_hold_email'; order_no:string; session_id?:string; payload?:Row; email_body?:Row}) {
  const key=notificationKey(targets.environment,orderId,notice.channel)
  const envelope={...targets,...notice,order_id:orderId,state:'pending',attempts:0,next_at:new Date().toISOString(),
    message_id:createHash('sha256').update(key).digest('hex')}
  await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now())
    ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,['paid_'+randomUUID(),key,JSON.stringify(envelope)])
}
