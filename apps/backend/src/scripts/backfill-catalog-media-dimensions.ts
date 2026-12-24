import { parseArgs } from 'node:util'
import type { ExecArgs } from '@medusajs/framework/types'
import type { Connection } from '../modules/customization/store'
import { managementDb } from '../lib/store-management'
import { probeMediaDimensions, trustedMediaUrl } from '../lib/media-dimensions'
import { storedSize, type DimensionProbe } from '../lib/product-media-dimensions'
import type { DisplayDimensions } from '../shared/contracts'

export function options(args: string[]) {
  const { values:v } = parseArgs({args,options:{
    apply:{type:'boolean'},'dry-run':{type:'boolean'},force:{type:'boolean'},
    status:{type:'string',default:'published'},handle:{type:'string'},
    limit:{type:'string'},concurrency:{type:'string',default:'4'},
  }})
  if (v.apply && v['dry-run']) throw Error('Choose --dry-run or --apply')
  if (!['published','all'].includes(v.status)) throw Error('Expected --status published|all')
  const handles = v.handle?.split(',').map(h=>h.trim())
  if (handles?.some(h=>!h)) throw Error('Invalid --handle')
  const limit = Number(v.limit ?? Number.MAX_SAFE_INTEGER), concurrency = Number(v.concurrency)
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Expected positive --limit')
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw Error('Expected --concurrency 1..16')
  return {apply:!!v.apply,force:!!v.force,status:v.status,handles,limit,concurrency}
}

type Product = { id:string; handle:string; thumbnail:string|null; metadata:Record<string,any>|null }
type Slot = { path:string[]; prefix:string; urlKey:string; url:string; original:Record<string,any> }
type Change = Slot & {size:DisplayDimensions}

function mediaSlots(p: Product) {
  const m = p.metadata ?? {}, legacy = m.legacy ?? {}
  const slots:Slot[] = []
  function add(original:Record<string,any>,path:string[],urlKey:string,prefix:string,url = original[urlKey]) {
    if (typeof url === 'string' && url.trim()) slots.push({original,path,prefix,urlKey,url})
  }
  add(m,[],'catalog_cover_video','catalog_cover_video_')
  if (legacy.video) add(legacy,['legacy'],'video','video_')
  else add(m,[],'video','video_')
  add(m,[],'thumbnail','image_',p.thumbnail)
  if (Array.isArray(legacy.gallery_images)) legacy.gallery_images.forEach((item,i)=>{
    if (item && typeof item === 'object') add(item,['legacy','gallery_images',String(i)],'url','')
  })
  return slots
}

// PostgreSQL rechecks the WHERE clause after concurrent updates. Match each
// URL (including its array position) and its old pair, never the whole document.
// Only the leaf numbers are changed, even for nested gallery items.
async function compareAndSet(db:Connection, p:Product, changes:Change[],status:string) {
  const params:unknown[] = [p.id,status]
  function bind(value:unknown) {
    params.push(value)
    return '$'+params.length
  }
  let expression = "coalesce(nullif(metadata,'null'::jsonb),'{}'::jsonb)"
  const conditions = ["id=$1","deleted_at IS NULL","($2='all' OR status='published')"]
  for (const {path,prefix,urlKey,url,original,size} of changes) {
    const source = urlKey === 'thumbnail' ? 'thumbnail' : 'metadata #>> '+bind([...path,urlKey])+'::text[]'
    conditions.push(source+' = '+bind(url))
    if (urlKey === 'video' && !path.length) conditions.push("coalesce(metadata#>>'{legacy,video}','')=''")
    for (const key of ['width','height'] as const) {
      const field = prefix+key
      const target = bind([...path,field])+'::text[]'
      conditions.push("coalesce(metadata #> "+target+",'null'::jsonb) = "+bind(JSON.stringify(original[field] ?? null))+'::jsonb')
      expression = 'jsonb_set('+expression+','+target+',to_jsonb('+bind(size[key])+'::int))'
    }
  }
  const {rows} = await db.query('UPDATE product SET metadata='+expression+',updated_at=now() WHERE '+
    conditions.join(' AND ')+' RETURNING id',params)
  return rows.length > 0
}

export async function backfill(db:Connection, opts:ReturnType<typeof options>, probe:DimensionProbe = probeMediaDimensions) {
  const cache = new Map<string,ReturnType<DimensionProbe>>()
  const report = {mode:opts.apply?'apply':'dry-run',scanned:0,missing:0,unique_urls:0,would_update:0,updated:0,
    skipped:0,failed:0,details:[] as {handle:string;reason:string}[]}
  async function processProduct(p:Product) {
    const slots = mediaSlots(p)
    if (slots.some(s=>!storedSize(s.original,s.prefix))) report.missing++
    const changes:Change[] = []
    for (const slot of slots) {
      const existing = storedSize(slot.original,slot.prefix)
      if (existing && !opts.force) continue
      const key = trustedMediaUrl(slot.url)
      const label = [...slot.path,slot.urlKey].join('.')
      if (!key) {
        report.details.push({handle:p.handle,reason:label+' untrusted URL'})
        continue
      }
      if (!cache.has(key)) cache.set(key,probe(key).catch(()=>null))
      const size = await cache.get(key)!
      if (!size) {
        report.failed++
        report.details.push({handle:p.handle,reason:label+' probe failed'})
      } else if (size.width !== existing?.width || size.height !== existing.height) changes.push({...slot,size})
    }
    if (!changes.length) { report.skipped++; return }
    report.would_update++
    if (!opts.apply) return
    try {
      if (await compareAndSet(db,p,changes,opts.status)) report.updated++
      else {
        report.skipped++
        report.details.push({handle:p.handle,reason:'CAS media or visibility changed'})
      }
    } catch (error) {
      report.failed++
      report.details.push({handle:p.handle,reason:'write failed '+((error as {code?:string}).code ?? '')})
    }
  }
  let cursor = ''
  while (report.scanned < opts.limit) {
    const {rows} = await db.query<Product>(`SELECT id,handle,thumbnail,metadata FROM product
      WHERE deleted_at IS NULL AND ($1='all' OR status='published') AND id>$2
      AND ($3::text[] IS NULL OR handle=ANY($3::text[])) ORDER BY id LIMIT $4`,
      [opts.status,cursor,opts.handles ?? null,Math.min(100,opts.limit-report.scanned)])
    if (!rows.length) break
    report.scanned += rows.length
    cursor = rows[rows.length-1].id
    let index = 0
    await Promise.all(Array.from({length:Math.min(opts.concurrency,rows.length)},async()=>{
      while (index < rows.length) await processProduct(rows[index++])
    }))
  }
  report.unique_urls = cache.size
  return report
}

async function execute(args:string[]) {
  if (!process.env.DATABASE_URL) throw Error('DATABASE_URL is required')
  const result = await backfill(managementDb(),options(args))
  console.log(JSON.stringify(result,null,2))
  if (result.failed) process.exitCode = 1
}

export default async function run({args}:ExecArgs) {
  const separator = process.argv.indexOf('--')
  await execute(separator < 0 ? args : process.argv.slice(separator+1))
}

if (require.main === module) {
  execute(process.argv.slice(2)).catch(error=>{
    console.error(error.message)
    process.exitCode = 1
  }).finally(async()=>{ if (process.env.DATABASE_URL) await managementDb().end() })
}
