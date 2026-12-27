import { pinEditor } from '../../modules/high-custom-pins/service'
import type HighCustomPinsService from '../../modules/high-custom-pins/service'
import { dailyMedia, dailyRecords, mediaHosts, pinChannels, PinsError, type Reader } from '../../modules/high-custom-pins/validation'
import { highCustomPinMediaUrl, publicText, type PinItem, type PinScope } from '../../shared/contracts/high-custom-pins'
import { pinChangesSchema, safePinSummary, type MarketingHubRequest } from '../../shared/contracts/marketing-hub'
import { fieldText } from '../daily-sync/source'
import { pinCandidatePage, productHeaders } from '../storefront-catalog-reads'
import { catalogCardVideo } from '../storefront-catalog-media'
import { pinChanges } from '../pin-audit'

function title(value:unknown) {
  const text = publicText(value)
  return text && !/@|https?:|\+?\d[\d -]{8,}/i.test(text) ? text : null
}
const code = (v:unknown)=>typeof v==='string' && /^[a-z0-9_#./+ -]{1,120}$/i.test(v) && !/\/\/|\d{10,}/.test(v) ? v : null
function mediaProjector() {
  const hosts = mediaHosts()
  return (v:unknown)=>highCustomPinMediaUrl(v,hosts)
}
const iso = (date:string|Date)=>new Date(date).toISOString()

export async function products(db:Reader,{scope,limit,offset,q}:MarketingHubRequest<'products'>) {
  const media = mediaProjector()
  const page = await pinCandidatePage(db,await pinChannels(db),scope==='all' ? null : scope,{limit,offset,q:q || undefined})
  return {scope,limit,offset,total:page.total,items:page.items.map(p=>{
    const cover_video_url = media(p.catalog_cover_video)
    return {product_id:p.id,product_handle:p.handle,title:title(p.title) ?? '',sku_preview:code(p.sku_preview),
      category_handles:p.category_handles.filter((v:string)=>/^[\w.-]{1,160}$/.test(v)).sort(),
      thumbnail:media(p.thumbnail),cover_video_url,
      video_url:media(catalogCardVideo(p.metadata,{excludeCover:cover_video_url}).video_url),
      deposit_hint:p.deposit_cents>0 ? 'Start with $'+(p.deposit_cents/100)+' deposit' : null,updated_at:iso(p.updated_at)}
  })}
}

function published(value:unknown) {
  const raw = fieldText(value)
  let ms = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw)
  if (ms<1e12) ms*=1000
  return Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString() : null
}

export async function daily(db:Reader,{limit,offset,q}:MarketingHubRequest<'daily'>) {
  const hosts = mediaHosts()
  const rows = [...await dailyRecords(db)].flatMap(([daily_record_id,row])=>{
    const fields = row.fields
    const product_code = code(fieldText(fields['产品编号'] ?? fields.product_code))
    const suggested_title = title(fieldText(row.title ?? fields.title ?? fields['标题']))
    if (q && ![daily_record_id,product_code,suggested_title].some(v=>v?.toLowerCase().includes(q.toLowerCase()))) return []
    const media = row.media.flatMap((raw,media_index)=>{
      const item = dailyMedia(raw,hosts)
      return item ? [{media_index,media_type:item.video ? 'video' : 'image',media_url:item.url,
        poster_url:item.poster_url,width:item.width,height:item.height}] : []
    })
    return media.length ? [{daily_record_id,product_code,suggested_title,media,
      published_at:published(row.published_at ?? fields['时间'] ?? fields.published_at)}] : []
  })
  return {limit,offset,total:rows.length,items:rows.slice(offset,offset+limit)}
}

export async function detail(service:HighCustomPinsService,scope:PinScope) {
  const {version,items,draft,updated_by,...state} = await service.detail(scope,service.db,true)
  const ids = [...items,...(draft?.items ?? [])].flatMap(p=>p.kind==='product' ? [p.product_id] : [])
  const cards = ids.length ? await productHeaders(service.db,await pinChannels(service.db),{limit:ids.length,offset:0},
    {category:scope==='all' ? null : scope,ids,handles:[]}) : []
  const media = mediaProjector()
  const byId = new Map(cards.map(p=>[p.id,p]))
  function display(items:PinItem[]) {
    return items.map(p=>{
      const card = p.kind==='product' ? byId.get(p.product_id) : undefined
      const common = {kind:p.kind,pin_id:p.pin_id,position:p.position}
      return p.kind==='product' ? {...common,title:title(card?.title),thumbnail:media(card?.thumbnail),
        cover_video_url:media(card?.catalog_cover_video)} : {...common,title:title(p.title),
        thumbnail:media(p.cover_image_url),cover_video_url:media(p.cover_video_url ?? p.full_video_url)}
    })
  }
  return {...state,live_version:version,updated_by:updated_by ? pinEditor(updated_by) : null,
    items,display_items:display(items),
    draft:draft && {...draft,display_items:display(draft.items)}}
}

export async function diff(service:HighCustomPinsService,scope:PinScope) {
  const {version,revision,draft,items} = await service.detail(scope)
  return {scope,live_version:version,draft_revision:revision,draft_updated_by:draft?.updated_by ?? null,
    draft_updated_at:draft?.updated_at ?? null,...pinChanges(items,draft?.items ?? items)}
}

export async function history(db:Reader,scope:PinScope,{limit,offset,include_items}:MarketingHubRequest<'history'>,version?:number) {
  const {rows} = await db.query(`SELECT v.version,v.summary,jsonb_array_length(v.items_json) AS count,
    v.published_at,v.published_by,${include_items ? 'v.items_json AS items,' : ''}
    (SELECT actor_name FROM d4u_staff_audit_log WHERE resource_type IN ('high_custom_pins', 'high-custom-pins') AND resource_id=v.scope
      AND actor_id=v.published_by AND outcome='success' AND safe_summary_json->>'version'=v.version::text
      AND (safe_summary_json->>'action_kind' IN ('publish','prepend_publish','rollback','reset')
        -- Legacy CLI writes had no action_kind. Only releases changed the live version.
        OR (resource_type='high-custom-pins' AND safe_summary_json->>'action_kind' IS NULL
          AND safe_summary_json ? 'previous_version'
          AND safe_summary_json->>'previous_version' IS DISTINCT FROM v.version::text))
      ORDER BY occurred_at,id LIMIT 1) AS published_by_name
    FROM d4u_high_custom_pin_version v WHERE scope=$1 AND ($2::integer IS NULL OR version=$2)
    ORDER BY version DESC LIMIT $3 OFFSET $4`,[scope,version ?? null,limit,offset])
  const versions = rows.map(row=>({...row,published_at:iso(row.published_at)}))
  if (version) {
    if (!versions.length) throw new PinsError(404,'VERSION_NOT_FOUND')
    return {scope,...versions[0]}
  }
  const {rows:[{total}]} = await db.query('SELECT count(*)::int AS total FROM d4u_high_custom_pin_version WHERE scope=$1',[scope])
  return {scope,limit,offset,total,versions}
}

export async function logs(db:Reader,query:MarketingHubRequest<'logs'>) {
  const {limit,offset,scope,actor_open_id,action,from,to,q} = query
  const {rows:[page]} = await db.query(`WITH filtered AS (
    SELECT id,occurred_at,actor_open_id,actor_name,source_channel,resource_id AS scope,safe_summary_json AS info
    FROM d4u_staff_audit_log WHERE resource_type IN ('high_custom_pins', 'high-custom-pins')
      AND ($1::text IS NULL OR resource_id=$1)
      AND ($2::text IS NULL OR actor_open_id=$2)
      AND ($3::text IS NULL OR safe_summary_json->>'action_kind'=$3)
      AND ($4::timestamptz IS NULL OR occurred_at >= $4)
      AND ($5::timestamptz IS NULL OR occurred_at <= $5)
      AND ($6::text IS NULL OR strpos(lower(concat_ws(' ',actor_name,actor_open_id,resource_id,
        safe_summary_json->>'summary',safe_summary_json->'changes')),lower($6))>0)
    ), page AS (SELECT * FROM filtered ORDER BY occurred_at DESC,id DESC LIMIT $7 OFFSET $8)
    SELECT (SELECT count(*)::int FROM filtered) AS total,
      coalesce(json_agg(page ORDER BY occurred_at DESC,id DESC),'[]') AS items FROM page`,
    [scope ?? null,actor_open_id || null,action ?? null,from ?? null,to ?? null,q || null,limit,offset])
  return {limit,offset,total:page.total,items:page.items.map(({info,occurred_at,...row})=>({
    ...row,occurred_at:iso(occurred_at),actor_mode:info.actor_mode ?? null,ai_task_id:info.ai_task_id ?? null,
    action_kind:info.action_kind ?? null,version:info.version ?? null,revision:info.revision ?? null,
    previous_version:info.previous_version ?? null,previous_revision:info.previous_revision ?? null,
    count:info.count ?? null,summary:safePinSummary.safeParse(info.summary ?? info.error_code).data ?? null,
    changes:pinChangesSchema.safeParse(info.changes).data ?? null,
  }))}
}
