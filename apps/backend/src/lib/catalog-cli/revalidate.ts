import { createHmac } from 'node:crypto'

export async function revalidateStorefront(payload:{ tags:string[]; paths:string[] }) {
  const url = process.env.STOREFRONT_REVALIDATE_URL?.trim()
  const secret = process.env.STOREFRONT_REVALIDATE_INTERNAL_SECRET?.trim()
  const start = Date.now()
  const body = JSON.stringify(payload)
  if (url && secret) for (let attempt=0; attempt<2; attempt++) {
    try {
      const timestamp = String(Date.now())
      const signature = createHmac('sha256',secret).update(timestamp+'.'+body).digest('hex')
      const response = await fetch(url,{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(3000),headers:{
        'Content-Type':'application/json','X-D4U-Revalidate-Internal-Secret':secret,
        'X-D4U-Revalidate-Timestamp':timestamp,'X-D4U-Revalidate-Signature':signature,
      }})
      if (response.ok) return { status:'succeeded' as const,elapsed_ms:Date.now()-start }
    } catch { /* A committed release must remain successful even when the storefront is down. */ }
  }
  return { status:url && secret ? 'degraded' as const : 'disabled' as const }
}

export function revalidateTrackingConfig() {
  const warn = ()=>console.warn('Tracking configuration revalidation unavailable')
  void revalidateStorefront({tags:['tracking-config'],paths:[]})
    .then(result=>{ if (result.status!=='succeeded') warn() },warn)
}

export function revalidateCatalogFeeds() {
  return revalidateStorefront({tags:['catalog-feeds'],paths:[]})
}
