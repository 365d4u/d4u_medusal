import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { z } from 'zod'
import { highCustomPinMediaUrl, maxHighCustomPins, type PinItem, type PinScope } from '../../shared/contracts/high-custom-pins'
import { CATALOG_CLI_CHANNEL } from '../../shared/contracts/catalog-cli'
import { publicText } from '../../lib/high-custom-pins-projection'
import { productHeaders } from '../../lib/storefront-catalog-reads'
import { contentRecord } from '../../lib/store-management'
import { snapshot } from '../../lib/catalog-cli/timeline'
import { liveKey } from '../../lib/daily-sync/reconcile'
import { hidden, statusField } from '../../lib/daily-sync/source'

export type Reader = Pick<Pool,'query'>
export class PinsError extends Error {
  constructor(readonly status:number, readonly code:string, readonly details:object = {}) { super(code) }
}

export function mediaHosts(env:NodeJS.ProcessEnv = process.env) {
  return new Set((env.HIGH_CUSTOM_PINS_ALLOWED_MEDIA_HOSTS ?? 'img.3654u.top,img.365d4u.com')
    .split(',').map(host => host.trim().toLowerCase()).filter(Boolean))
}

const identity = {
  pin_id:z.string().regex(/^[\w.:-]{1,128}$/).optional(),
  // Allow round trips from get. Order is always derived from the array.
  position:z.number().int().optional(),
}
const label = (max:number) => z.string().trim().max(max).refine(v=>!v || !!publicText(v)).nullish()
const dimension = z.number().int().min(1).max(8192).nullish()
const url = z.string().refine(value=>!!highCustomPinMediaUrl(value,mediaHosts())).nullish()
const product = z.strictObject({
  ...identity,kind:z.literal('product'),
  product_id:z.string().regex(/^prod_[A-Za-z0-9_-]{1,120}$/).nullish(),
  product_handle:z.string().regex(/^(?!\.{1,2}$)[A-Za-z0-9._-]{1,160}$/).nullish(),
}).refine(p=>!!(p.product_id || p.product_handle))
const daily = z.strictObject({
  ...identity,kind:z.literal('daily_story'),from_daily:z.literal(true).optional(),
  daily_record_id:z.union([z.string().regex(/^[\w.:-]{1,128}$/),z.number().int().nonnegative()]).nullish(),
  media_index:z.number().int().nonnegative().nullish(),
  title:label(180),deposit_hint:label(120),
  cover_image_url:url,cover_video_url:url,full_video_url:url,
  cover_image_width:dimension,cover_image_height:dimension,cover_video_width:dimension,cover_video_height:dimension,
  full_video_width:dimension,full_video_height:dimension,duration_sec:z.number().positive().max(36000).nullish(),
}).refine(row=>row.daily_record_id != null || (!row.from_daily && !!(row.cover_image_url || row.cover_video_url || row.full_video_url)))
type Daily = z.infer<typeof daily>
const items = z.array(z.discriminatedUnion('kind',[product,daily])).max(maxHighCustomPins)
const version = z.number().int().positive()
const locks = { expected_revision:z.number().int().nonnegative().optional(),expected_live_version:version.nullish() }
const change = z.strictObject(locks)
export const requests = {
  validate:z.strictObject({items}), draft:z.strictObject({...locks,items}),
  prepend:z.strictObject({...locks,items:items.min(1),publish:z.boolean().optional(),dry_run:z.boolean().optional(),
    idempotency_key:z.string().regex(/^[\w.:-]{1,128}$/).optional()}),
  publish:change, reset:change, revoke:change, rollback:z.strictObject({...locks,version}),
}

const linked = (row:Daily) => row.from_daily || !(row.cover_image_url || row.cover_video_url || row.full_video_url)

// Read one published snapshot per batch. Never carry over other record fields.
async function dailyLookup(db:Reader,hosts:Set<string>) {
  const records = new Map<string,unknown[]>()
  for (const row of snapshot(await contentRecord(liveKey,db)).items) {
    if (row?.record_id == null || row.withdrawn || row.deleted_at || (row.status && row.status !== 'published')) continue
    const fields = row.fields ?? row
    try {
      if (hidden(fields['no post']) || fields[statusField] === '已下架') continue
    } catch { continue }
    const files = fields['每日出货素材']
    const media = files?.value ?? files
    if (Array.isArray(media)) records.set(String(row.record_id),media)
  }
  return (row:Daily) => {
    const file:any = records.get(String(row.daily_record_id))?.[row.media_index ?? 0]
    const url = highCustomPinMediaUrl(file?.media_url ?? file?.url ?? file?.tmp_url,hosts)
    if (!url) return null
    const video = [file.type,file.mime_type,file.file_type,file.media_type].some(v=>/^video(?:\/|$)/i.test(v)) ||
      /\.(mp4|mov|webm|m4v|m3u8)$/i.test(url)
    const width = dimension.safeParse(file.width).data ?? null
    const height = dimension.safeParse(file.height).data ?? null
    return {
      from_daily:true as const,
      cover_image_url:video ? null : url, cover_image_width:video ? null : width, cover_image_height:video ? null : height,
      cover_video_url:null,cover_video_width:null,cover_video_height:null,
      full_video_url:video ? url : null, full_video_width:video ? width : null, full_video_height:video ? height : null,
    }
  }
}

export async function refreshDaily(db:Reader,rows:PinItem[],hosts:Set<string>) {
  if (!rows.some(row=>row.kind === 'daily_story' && row.from_daily)) return rows
  const lookup = await dailyLookup(db,hosts)
  const result:PinItem[] = []
  for (const row of rows) {
    if (row.kind !== 'daily_story' || !row.from_daily) result.push(row)
    else {
      const media = lookup(row)
      if (media) result.push({...row,...media})
    }
  }
  return result
}

export async function normalize(db:Reader,scope:PinScope,raw:unknown):Promise<PinItem[]> {
  const rows = items.parse(raw)
  const refs = rows.filter(row=>row.kind === 'product')
  const products = new Map<string,string>()
  const handles = new Map<string,string>()
  if (refs.length) {
    const channels = await db.query('SELECT id FROM sales_channel WHERE name=$1 AND deleted_at IS NULL AND NOT is_disabled',[CATALOG_CLI_CHANNEL])
    if (channels.rows.length !== 1) throw new PinsError(503,'STOREFRONT_CHANNEL_UNAVAILABLE')
    const cards = await productHeaders(db,[channels.rows[0].id],{limit:60,offset:0},{
      category:scope === 'all' ? null : scope,
      ids:refs.flatMap(row=>row.product_id ?? []),handles:refs.flatMap(row=>row.product_handle ?? []),
    })
    for (const card of cards) {
      products.set(card.id,card.handle)
      handles.set(card.handle,card.id)
    }
  }
  const lookup = rows.some(row=>row.kind === 'daily_story' && linked(row)) ? await dailyLookup(db,mediaHosts()) : null
  const pins = new Set<string>(), seen = new Set<string>()
  return rows.map((row,index):PinItem=>{
    const pin_id = row.pin_id ?? randomUUID()
    const position = index+1
    if (pins.has(pin_id)) throw new PinsError(409,'DUPLICATE_PIN_ID',{position})
    pins.add(pin_id)
    if (row.kind === 'daily_story') {
      if (!linked(row)) return {...row,pin_id,position}
      const resolved = lookup?.(row)
      if (!resolved) throw new PinsError(400,'DAILY_MEDIA_UNAVAILABLE',{position})
      return {...row,...resolved,pin_id,position}
    }
    const product_id = row.product_id ?? handles.get(row.product_handle!)
    const product_handle = product_id && products.get(product_id)
    if (!product_id || !product_handle || (row.product_handle && row.product_handle !== product_handle))
      throw new PinsError(400,'PRODUCT_UNAVAILABLE',{position})
    if (seen.has(product_id)) throw new PinsError(409,'DUPLICATE_PRODUCT',{position})
    seen.add(product_id)
    return {kind:'product',pin_id,position,product_id,product_handle}
  })
}
