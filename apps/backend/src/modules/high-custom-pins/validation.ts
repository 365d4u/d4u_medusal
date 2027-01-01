import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { z } from 'zod'
import { highCustomPinMediaUrl, publicText, type PinItem, type PinScope } from '../../shared/contracts/high-custom-pins'
import { CATALOG_CLI_CHANNEL } from '../../shared/contracts/catalog-cli'
import { pinItemsSchema } from '../../shared/contracts/marketing-hub'
import { productHeaders } from '../../lib/storefront-catalog-reads'
import { contentRecord } from '../../lib/store-management'
import { snapshot } from '../../lib/catalog-cli/timeline'
import { liveKey } from '../../lib/daily-sync/reconcile'
import { fieldText, hidden, statusField } from '../../lib/daily-sync/source'

export type Reader = Pick<Pool,'query'>
export class PinsError extends Error {
  readonly details:object
  constructor(readonly status:number, readonly code:string, details:object|string = {}) {
    super(typeof details==='string' ? details : code)
    this.details = typeof details==='string' ? {message:details} : details
  }

  static permission(required_permission:'for-you-select'|'for-you-manage') {
    return new PinsError(403,'PERMISSION_DENIED',{required_permission,message:'Missing required permission: '+required_permission})
  }
}

export function mediaHosts(env:NodeJS.ProcessEnv = process.env) {
  return new Set((env.HIGH_CUSTOM_PINS_ALLOWED_MEDIA_HOSTS ?? 'img.3654u.top,img.365d4u.com')
    .split(',').map(host => host.trim().toLowerCase()).filter(Boolean))
}

const items = pinItemsSchema(mediaHosts)
type Daily = Extract<z.infer<typeof items>[number],{kind:'daily_story'}>
const dimension = z.number().int().min(1).max(8192).nullish()
const duration = z.number().positive().max(36000)
const version = z.number().int().positive()
const locks = { expected_revision:z.number().int().nonnegative().optional(),expected_live_version:version.nullish() }
const change = z.strictObject(locks)
export const requests = {
  validate:z.strictObject({items}), draft:z.strictObject({...locks,items}),
  prepend:z.strictObject({...locks,items:items.min(1),publish:z.boolean().optional(),dry_run:z.boolean().optional(),
    idempotency_key:z.string().regex(/^[\w.:-]{1,128}$/).optional()}),
  publish:change, reset:change, revoke:change, rollback:z.strictObject({...locks,version}),
}

const linked = (row:Daily,hub:boolean) => (hub && row.daily_record_id!=null) || row.from_daily || !(row.cover_image_url || row.cover_video_url || row.full_video_url)

// Read one published snapshot per batch. Never carry over other record fields.
export async function dailyRecords(db:Reader) {
  const records = new Map<string,{media:unknown[];fields:Record<string,unknown>;published_at:unknown;title:unknown}>()
  for (const row of snapshot(await contentRecord(liveKey,db)).items) {
    if (row?.record_id == null || !/^[\w.:-]{1,128}$/.test(String(row.record_id)) || row.withdrawn || row.deleted_at ||
        (row.status != null && row.status !== 'published')) continue
    const fields = row.fields ?? row
    try {
      if (hidden(fields['no post']) || fieldText(fields[statusField]) === '已下架') continue
    } catch { continue }
    const files = fields['每日出货素材']
    const media = files?.value ?? files
    if (Array.isArray(media)) records.set(String(row.record_id),{media,fields,published_at:row.published_at,title:row.title})
  }
  return records
}

export function dailyMedia(file:any,hosts:Set<string>) {
  const url = highCustomPinMediaUrl(file?.media_url ?? file?.url ?? file?.tmp_url,hosts)
  if (!url) return null
  const video = [file.type,file.mime_type,file.file_type,file.media_type].some(v=>/^video(?:\/|$)/i.test(v)) ||
    /\.(mp4|mov|webm|m4v|m3u8)$/i.test(url)
  const width = dimension.safeParse(file.width).data ?? null
  const height = dimension.safeParse(file.height).data ?? null
  const duration_sec = video ? duration.safeParse(file.duration_sec).data : undefined
  return {url,width,height,video,duration_sec,poster_url:highCustomPinMediaUrl(file.poster_url ?? file.thumbnail,hosts)}
}

async function dailyLookup(db:Reader,hosts:Set<string>) {
  const records = await dailyRecords(db)
  return (row:Daily) => {
    const files = records.get(String(row.daily_record_id))?.media
    if (!files) return null
    // Keep source indices intact. A newly prepended cover can shift a pinned video.
    const media = files.map(file=>dailyMedia(file,hosts))
    const index = row.media_index ?? 0
    const selected = media[index]
    const matched = media.find(item=>item?.video && item.url === row.full_video_url)
      ?? media.find(item=>item?.video && item.url === row.cover_video_url)
    if (!matched && !selected) return null
    // Only the leading image auto-pairs. Other image selections stay image-only.
    const video = matched ?? (selected?.video ? selected : index === 0 ? media.find(item=>item?.video) : null)
    const image = video ? media.find(item=>item && !item.video) : selected
    return {
      from_daily:true as const,
      cover_image_url:image?.url ?? null, cover_image_width:image?.width ?? null, cover_image_height:image?.height ?? null,
      cover_video_url:null,cover_video_width:null,cover_video_height:null,
      full_video_url:video?.url ?? null, full_video_width:video?.width ?? null, full_video_height:video?.height ?? null,
      duration_sec:video ? video.duration_sec ?? row.duration_sec ?? null : null,
    }
  }
}

export async function refreshDaily<T extends PinItem>(db:Reader,rows:T[],hosts:Set<string>) {
  if (!rows.some(row=>row.kind === 'daily_story' && row.from_daily)) return rows
  const lookup = await dailyLookup(db,hosts)
  const result:T[] = []
  for (const row of rows) {
    if (row.kind !== 'daily_story' || !row.from_daily) result.push(row)
    else {
      const media = lookup(row)
      if (media) result.push({...row,...media})
    }
  }
  return result
}

export async function pinChannels(db:Reader) {
  const channels = await db.query('SELECT id FROM sales_channel WHERE name=$1 AND deleted_at IS NULL AND NOT is_disabled',[CATALOG_CLI_CHANNEL])
  if (channels.rows.length !== 1) throw new PinsError(503,'STOREFRONT_CHANNEL_UNAVAILABLE')
  return [channels.rows[0].id as string]
}

export async function normalize(db:Reader,scope:PinScope,raw:unknown,hub=false):Promise<PinItem[]> {
  const rows = items.parse(raw)
  const refs = rows.filter(row=>row.kind === 'product')
  const products = new Map<string,string>()
  const handles = new Map<string,string>()
  if (refs.length) {
    const cards = await productHeaders(db,await pinChannels(db),{limit:60,offset:0},{
      category:scope === 'all' ? null : scope,
      ids:refs.flatMap(row=>row.product_id ?? []),handles:refs.flatMap(row=>row.product_handle ?? []),
    })
    for (const card of cards) {
      if (hub && !publicText(card.title)) continue
      products.set(card.id,card.handle)
      handles.set(card.handle,card.id)
    }
  }
  const lookup = rows.some(row=>row.kind === 'daily_story' && linked(row,hub)) ? await dailyLookup(db,mediaHosts()) : null
  const pins = new Set<string>(), seen = new Set<string>()
  return rows.map((row,index):PinItem=>{
    const pin_id = row.pin_id ?? randomUUID()
    const position = index+1
    if (pins.has(pin_id)) throw new PinsError(409,'DUPLICATE_PIN_ID',{position})
    pins.add(pin_id)
    if (row.kind === 'daily_story') {
      if (!linked(row,hub)) return {...row,pin_id,position}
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
