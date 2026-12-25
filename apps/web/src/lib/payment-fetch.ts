// Keep the deadline active through body consumption, including a stalled
// response after successful headers. Preserve cancellation from the caller.
export async function paymentFetch(fetchImpl:typeof fetch,path:string,init:RequestInit) {
  const deadline=AbortSignal.timeout(25_000)
  const signal=init.signal ? AbortSignal.any([init.signal,deadline]) : deadline
  try {
    const response=await fetchImpl(path,{...init,signal})
    const rawText=await response.text()
    return {response,rawText}
  } catch (error) {
    if (deadline.aborted) throw new Error('This is taking a little longer. Please try again.')
    throw error
  }
}
