export interface Job {job_id:string,source_url:string,lease:string}
export interface State {
  streams:{stream_key:string,cursor_ts:string|null}[]
  media_jobs:Job[]
  conflict_emails?:string[]
  summary?:{order_count:number,order_digest:string}
}
export function required(name:string) {
  const value=process.env[name]?.trim()
  if (!value) throw new Error('Missing configuration')
  return value
}
export function integer(name:string,fallback:number,max:number) {
  const n=Number(process.env[name]??fallback)
  if (!Number.isSafeInteger(n) || n<1 || n>max) throw new Error('Invalid configuration')
  return n
}
export function endpoint(value:string) {
  const u=new URL(value)
  if (u.username || u.password || u.pathname!=='/' || u.search || u.hash ||
    !(u.protocol==='https:' || (u.protocol==='http:' && u.hostname==='127.0.0.1')))
    throw new Error('Invalid endpoint')
  return u.origin
}
export function apiClient() {
  const base=endpoint(required('FLOW_SYNC_API_URL'))+'/admin/internal/flow-sync/'
  const token=required('FLOW_SYNC_API_TOKEN')
  return async function request<T=unknown>(path:string,body?:unknown):Promise<T> {
    const response=await fetch(base+path,{
      method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(120000),
      headers:{'X-Flow-Sync-Token':token,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined,
    })
    if (!response.ok) throw new Error('Sync request rejected')
    return await response.json() as T
  }
}
