import { createHash, createHmac } from 'node:crypto'
import { customAmqpSender, normalizeQueue, PublishUnknown } from './custom-outbox-amqp'
import type { OrderCenterEvent } from '../shared/contracts'

export const orderTargets=['webhook','amqp'] as const
export type OrderTarget=typeof orderTargets[number]
export type OrderTransport={
  connect?: Parameters<typeof customAmqpSender>[1]
  fetch?: typeof fetch
}
type Sender = {hash:string; start:number; send:(event:OrderCenterEvent)=>Promise<void>}

// Pin the destination at enqueue. Missing or changed configuration never flushes old backlog.
export function orderSender(target:OrderTarget, transport:OrderTransport={}, env=process.env):Sender|null {
  const start=Date.parse(env.ORDER_CENTER_EVENTS_START_AT??'')
  if (!Number.isFinite(start) || !['test','production'].includes(env.BUSINESS_ENVIRONMENT??'')) return null
  const hash=(...parts:string[])=>createHash('sha256').update(JSON.stringify([env.BUSINESS_ENVIRONMENT,...parts])).digest('hex')
  if (target==='amqp') {
    const queue=normalizeQueue(env.ORDER_CENTER_AMQP_QUEUE)
    const url=env.ORDER_CENTER_AMQP_URL
    if (!queue || !url || queue.toLowerCase()===normalizeQueue(env.CUSTOM_ORDER_AMQP_QUEUE)?.toLowerCase()) return null
    try {
      const send=customAmqpSender({...env,CUSTOM_ORDER_AMQP_URL:url,CUSTOM_ORDER_AMQP_QUEUE:queue},transport.connect)
      const endpoint=new URL(url)
      return send && {start,send,hash:hash(queue,endpoint.host,endpoint.pathname)}
    } catch { return null }
  }
  const url=env.ORDER_CENTER_WEBHOOK_URL
  const secret=env.ORDER_CENTER_WEBHOOK_SECRET
  if (!url || !secret || !URL.canParse(url) || new URL(url).protocol!=='https:') return null
  return {start,hash:hash(url),send:async event=>{
    const body=JSON.stringify(event)
    const timestamp=String(Math.floor(Date.now()/1000))
    const signature=createHmac('sha256',secret).update(timestamp+'.'+event.event_id+'.'+body).digest('hex')
    const response=await (transport.fetch??fetch)(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{'Content-Type':'application/json','X-Event-Key':event.event_id,'X-Event-Timestamp':timestamp,
        'X-Event-Signature':'sha256='+signature},body})
      .catch((error:unknown)=>{
        const code=(error as {cause?:{code?:string}})?.cause?.code
        if (code && ['ENOTFOUND','ECONNREFUSED','EAI_AGAIN'].includes(code)) throw error
        throw new PublishUnknown('HTTP_RESPONSE_UNKNOWN')
      })
    await response.body?.cancel().catch(()=>{})
    if (!response.ok) throw new Error('HTTP_'+response.status)
  }}
}
