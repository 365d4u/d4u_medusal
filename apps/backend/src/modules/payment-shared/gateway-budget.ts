import { AsyncLocalStorage } from 'node:async_hooks'
import { gatewaySample, paymentFailure } from '../../lib/payment-alerts'

// One absolute deadline per inbound request, including lock waits, OAuth,
// status reads, trade closure and any subsequent capture. Never race or
// abandon the database workflow while it still owns the business lock.
const deadline=new AsyncLocalStorage<AbortSignal>()
export function withGatewayBudget<T>(work:()=>T,ms=21_000):T {
  return deadline.run(deadline.getStore() ?? AbortSignal.timeout(ms),work)
}

export async function gatewayFetch(channel:'ocean'|'paypal',transport:typeof fetch,url:string,init:RequestInit) {
  const budget=deadline.getStore()
  const signal=budget && init.signal ? AbortSignal.any([budget,init.signal]) : budget ?? init.signal
  signal?.throwIfAborted()
  gatewaySample(channel)
  try {
    return await transport(url,{...init,signal})
  } catch (error) {
    paymentFailure('gateway_connection',channel)
    throw error
  }
}

// Headers can arrive before a network timeout. Count interrupted reads too,
// while keeping provider declines and malformed JSON out of transport metrics.
export async function gatewayRead<T>(channel:'ocean'|'paypal',read:Promise<T>) {
  try { return await read }
  catch (error) {
    if (error instanceof Error && ['TypeError','AbortError','TimeoutError'].includes(error.name))
      paymentFailure('gateway_connection',channel)
    throw error
  }
}
