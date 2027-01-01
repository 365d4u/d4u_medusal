import { createHmac } from 'node:crypto'
import { z } from 'zod'
import { classify, mediaType, orderNumber, skipFinishedFolder } from './classifier'
import type { OrderStageMediaBucket } from '../../shared/contracts'

export const enabled = () => process.env.PDS_AUTO_SYNC_ENABLED==='true'
export function setting(name:string, fallback:number, max=10080) {
  const n = Number(process.env['PDS_AUTO_SYNC_'+name] || fallback)
  if (!Number.isSafeInteger(n) || n<1 || n>max) throw Error('Invalid PDS setting')
  return n
}
export const prefix = ()=>process.env.MEDIA_PROCESSOR_KEY_PREFIX || 'c365/order-media'
const id = z.string().regex(/^[\w-]{1,128}$/)
export const fileSchema = z.object({file_id:id, parent_file_id:id, name:z.string().min(1).max(512),
  content_hash:z.string().regex(/^[0-9a-f]{40}$/i).toLowerCase(), revision_id:id.nullish(),
  created_at:z.iso.datetime({offset:true}), updated_at:z.iso.datetime({offset:true})})
export class MediaHttpError extends Error {
  constructor(readonly stage:'pds_get'|'pds_download'|'pds_api'|'cf_submit'|'cf_poll', readonly status:number) {
    super('Remote failure')
  }
}
export class RecycleBinError extends Error {
  constructor() { super('pds_recycle_bin') }
}
async function json(stage:MediaHttpError['stage'], base:string, path:string, headers:Record<string,string>, body?:string) {
  const url = new URL(path,base)
  if (url.protocol!=='https:' || url.username || url.password) throw Error('Invalid endpoint')
  // Review submission streams up to 120 MiB inside Cloudflare before the 202.
  const timeout = path === '/review-media/jobs' ? 135000 : 30000
  const res = await fetch(url,{method:body?'POST':'GET',body,redirect:'error',signal:AbortSignal.timeout(timeout),
    headers:{...headers,'Content-Type':'application/json'}})
  if (!res.ok) {
    if (stage==='pds_download' && res.status===403) {
      const error = await res.json().catch(()=>null)
      if (error?.code==='ForbiddenFileInTheRecycleBin') throw new RecycleBinError()
    } else await res.body?.cancel().catch(()=>{})
    throw new MediaHttpError(stage,res.status)
  }
  return res.json()
}
export function pds(drive_id:string, method:string, params:Record<string,unknown>) {
  const key = process.env.PDS_API_KEY
  if (!key) throw Error('PDS unavailable')
  const stage = method==='get'?'pds_get':method==='get_download_url'?'pds_download':'pds_api'
  return json(stage,process.env.PDS_BASE_URL || 'https://bj21063.api.aliyunfile.com','/v2/file/'+method,
    {Authorization:'Bearer '+key},JSON.stringify({...params,drive_id}))
}
export async function processor(path:string, data?:object) {
  const key = process.env.MEDIA_PROCESSOR_HMAC_SECRET
  if (!key) throw Error('Processor unavailable')
  const body = data ? JSON.stringify(data) : ''
  const ts = String(Math.floor(Date.now()/1000))
  const sig = createHmac('sha256',key).update([ts,data?'POST':'GET',path,body].join('\n')).digest('hex')
  return json(data && path.endsWith('/jobs')?'cf_submit':'cf_poll',process.env.MEDIA_PROCESSOR_URL!,path,{'X-Timestamp':ts,'X-Signature':sig},body || undefined)
}

type RecentFile = {
  file:z.infer<typeof fileSchema>
  kind:NonNullable<ReturnType<typeof mediaType>>
  stage:OrderStageMediaBucket
  order:string
  review:boolean
  hint:string|null
}

export async function locateSource(drive:string,file:RecentFile['file'],
  cache=new Map<string,{name:string;parent_file_id:string}>()):Promise<RecentFile|undefined> {
  const kind = mediaType(file.name)
  if (!kind || /[/\\]/.test(file.name)) return
  const dirs:string[] = []
  let parent = file.parent_file_id
  while (parent!=='root') {
    if (dirs.length>=32) throw Error('Invalid path')
    if (!cache.has(parent)) cache.set(parent,await pds(drive,'get',{file_id:parent}))
    const dir = cache.get(parent)!
    dirs.unshift(dir.name)
    parent = id.parse(dir.parent_file_id)
  }
  const finished = drive==='1040'
  if (finished && dirs[0]!=='B每日出货-Daily finished products') return
  const i = dirs.findIndex(name=>!!orderNumber(name))
  if (i<0) return
  const order = orderNumber(dirs[i])!
  if (finished && !/^CD\d{2,4}[A-Z]{3}\d{3,6}$/.test(order)) return
  const path = dirs.slice(i+1)
  const result = classify(order,[...path,file.name].join('/'))
  if (['blocked','archived_subdir'].includes(result.decision)) return
  if (finished && (!/\.(jpe?g|png|webp|heic|mp4|mov)$/i.test(file.name) || path.some(skipFinishedFolder))) return
  if (!finished && (result.decision!=='include' || result.stage==='finished')) return
  const stage = (finished?'finished':result.stage) as OrderStageMediaBucket
  const review = finished && /返|重做|补发|rework/i.test(dirs.join('/'))
  return {file,kind,stage,order,review,hint:result.version_hint}
}

export async function recent(drive:string, since:Date, enqueue:(item:RecentFile)=>Promise<boolean>) {
  const limit = setting('MAX_FILES_PER_SCAN',500,2500)
  const cache = new Map<string,{name:string;parent_file_id:string}>()
  const seen = new Set<string>()
  const files:RecentFile[] = []
  // A single ordered stream keeps both timestamp predicates behind the same watermark.
  const from = since.toISOString().slice(0,19)
  const query = 'type = "file" and (category = "image" or category = "video") and '+
    `(updated_at >= "${from}" or created_at >= "${from}")`
  const markers = new Set<string>()
  let marker = ''
  let pages = 0
  do {
    if (markers.has(marker)) throw Error('Repeated marker')
    markers.add(marker)
    const page = await pds(drive,'search',{query,marker,limit:100,order_by:'updated_at ASC'})
    for (const [index,raw] of page.items.entries()) {
      if (raw?.trashed===true) continue
      const parsed = fileSchema.safeParse(raw)
      if (!parsed.success || seen.has(parsed.data.file_id) || (raw.drive_id && raw.drive_id!==drive)) continue
      const file = parsed.data
      seen.add(file.file_id)
      const item = await locateSource(drive,file,cache)
      if (!item) continue
      if (!await enqueue(item)) continue
      files.push(item)
      if (files.length===limit) {
        return {files,truncated:index+1<page.items.length || !!page.next_marker}
      }
    }
    marker = page.next_marker
    // Replayed pages must be free, even if an entire backlog shares one timestamp.
    if (marker && files.length && ++pages>=100) return {files,truncated:true}
  } while (marker)
  return {files,truncated:false}
}
