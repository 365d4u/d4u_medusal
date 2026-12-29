import { flowProductType } from '../../shared/contracts/flow-product-type'
import { orderKey } from '../../adapters/flow-studio-orders'
import { studioOrderNumber, studioStages, type StudioMedia, type StudioStage, type StudioOrderDetail } from '../../shared/contracts/studio-order'

// Only the exporter's explicit storefront projection is accepted. Never spread a source row into JSONB.
export type FlowProduct = {
  is_website_order_raw?: string|null
  product_type?: string|null
  custom_type?: string|null
  compat?: {custom_type?:string|null}
  product_no: string
  customer_no?: string | null
  email?: string | null
  multi_cus_same_email?: boolean
  product_name?: string | null
  status?: string | null
  product_stage?: string | null
  preview_urls?: string[]
  reference_urls?: string[]
  invalid_media_url?: boolean
  total_price_amount?: string | number | null
  total_received_amount?: string | number | null
  source_updated_at?: string | null
  detail_json?: {
    stage_updates?: Partial<Record<StudioStage, string>>
    galleries?: Record<string, string[]>
    payments?: { paid_at: string, amount: string }[]
    shipment?: Partial<NonNullable<StudioOrderDetail['shipment']>>
  } | null
}

function plain(value: unknown, limit: number) {
  return typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit) : ''
}

function date(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return null
  if (!Number.isFinite(Date.parse(value))) return null
  return new Date(value.slice(0, 10)).toISOString().slice(0, 10) === value.slice(0, 10) ? value : null
}

// Parse the decimal string exactly, including negative receipts. Never round sub-cent input.
function cents(value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const parts = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim())
  if (!parts) return null
  const amount = Number(parts[1] + parts[2] + (parts[3] ?? '').padEnd(2, '0'))
  return Number.isSafeInteger(amount) ? amount : null
}

function stage(status: string, phase: unknown): StudioStage | null {
  if (/^flat design\b/i.test(status)) return 'sketch'
  if (/^3d\b/i.test(status)) return 'cad'
  if (/^(in production|production preparation|making (wax|casting) mold|quality check)$/i.test(status)) return 'production'
  if (/^ready for shipment$/i.test(status)) return 'ready'
  if (/^shipping in progress$/i.test(status)) return 'shipping'
  if (/^delivered$/i.test(status)) return 'delivered'
  if (status) return null
  switch (phase) {
    case '首稿阶段': return 'sketch'
    case '3D阶段': return 'cad'
    case '生产阶段': return 'production'
    case '库存阶段': return 'ready'
    case '物流阶段': return 'shipping'
    default: return null
  }
}

export const galleryKinds = {
  sketch:'flat_design', cad:'3d_design', wax:'wax_mold', casting:'silver_mold',
  polish:'polish_mold', finished:'finished_image', additional:'extra_shot',
} as const

export function studioMedia(raw: unknown): StudioMedia | null {
  if (typeof raw !== 'string' || raw.length > 2048 ||
      !/^https:\/\/img\.(365d4u\.cn|3654u\.top)\/[^\\\s?#\x00-\x1f\x7f-\x9f]+$/.test(raw) ||
      !URL.canParse(raw)) return null
  const url = new URL(raw)
  if (url.href.length > 2048) return null
  if (/\.(mp4|mov|webm|m4v)$/i.test(url.pathname)) return { type:'video', url:url.href }
  if (/\.(png|jpe?g|webp|gif|avif)$/i.test(url.pathname)) return { type:'image', url:url.href }
  return null
}

function media(values: unknown, flags: Set<string>) {
  const items: StudioOrderDetail['galleries'][number]['media'] = []
  const seen = new Set<string>()
  for (const item of Array.isArray(values) ? values : []) {
    const safe = studioMedia(typeof item === 'string' ? item : item?.url)
    if (!safe) {
      flags.add('invalid_media_url')
      continue
    }
    if (!seen.has(safe.url)) items.push(safe)
    seen.add(safe.url)
  }
  return items
}

// Signed links and unapproved attachment metadata must not travel with the snapshot.
// Preserve a diagnostic for rejected URLs without storing the rejected strings.
export function snapshotMedia(row: FlowProduct) {
  const flags = new Set<string>()
  const urls = (value: unknown) => media(value,flags).map(item => item.url)
  const galleries: Record<string,string[]> = {}
  for (const key of Object.values(galleryKinds)) {
    const items = urls(row.detail_json?.galleries?.[key])
    if (items.length) galleries[key] = items.slice(0,24)
  }
  const preview_urls = urls(row.preview_urls)
  const reference_urls = urls(row.reference_urls)
  return {preview_urls,reference_urls,invalid_media_url:flags.has('invalid_media_url'),
    detail_json:{...row.detail_json,galleries}}
}

function details(row: FlowProduct, status: string, flags: Set<string>, galleryLimit = 24) {
  const extra = row.detail_json
  const stage_updates: StudioOrderDetail['stage_updates'] = {}
  for (const key of studioStages) {
    const at = date(extra?.stage_updates?.[key])
    if (at) stage_updates[key] = at
  }
  const galleries: StudioOrderDetail['galleries'] = []
  for (const kind of Object.keys(galleryKinds) as (keyof typeof galleryKinds)[]) {
    const items = media(extra?.galleries?.[galleryKinds[kind]], flags)
    if (items.length) galleries.push({kind,media:items.slice(0,galleryLimit)})
  }
  const payments: StudioOrderDetail['payments'] = []
  for (const entry of Array.isArray(extra?.payments) ? extra.payments : []) {
    const paid_at = date(entry?.paid_at)
    const amount_cents = cents(entry?.amount)
    if (paid_at && amount_cents !== null && amount_cents > 0) payments.push({paid_at,amount_cents})
  }
  const delivery = extra?.shipment
  const shipment = {
    carrier:plain(delivery?.carrier,60) || null, tracking_number:plain(delivery?.tracking_number,100) || null,
    shipped_at:date(delivery?.shipped_at), estimated_delivery:date(delivery?.estimated_delivery),
  }
  return { current_stage:stage(status,row.product_stage), stage_updates, galleries, payments,
    shipment:Object.values(shipment).some(Boolean) ? shipment : null }
}

// Apply the same nested allowlists when reading a stored detail. Only the
// outer JSON keys are constrained by PostgreSQL. Payments are already cents.
export type StageMediaRow = { gallery_kind: keyof typeof galleryKinds, media_url: string }

export function storedFlowDetail(input: Partial<StudioOrderDetail>, stageMedia: StageMediaRow[] = []) {
  const galleries: Record<string, string[]> = {}
  for (const group of Array.isArray(input.galleries) ? input.galleries : []) {
    if (group && Object.prototype.hasOwnProperty.call(galleryKinds, group.kind) && Array.isArray(group.media)) {
      const key = galleryKinds[group.kind]
      for (const item of group.media) (galleries[key] ??= []).push(item?.url)
    }
  }
  for (const {gallery_kind,media_url} of stageMedia) {
    (galleries[galleryKinds[gallery_kind]] ??= []).push(media_url)
  }
  const projected = details({ product_no: '', detail_json: {
    galleries, stage_updates: input.stage_updates, shipment: input.shipment ?? undefined,
  } }, '', new Set(), 48)
  projected.current_stage = input.current_stage && studioStages.includes(input.current_stage) ? input.current_stage : null
  for (const payment of Array.isArray(input.payments) ? input.payments : []) {
    const paid_at = date(payment?.paid_at)
    if (paid_at && Number.isSafeInteger(payment.amount_cents) && payment.amount_cents > 0)
      projected.payments.push({ paid_at, amount_cents: payment.amount_cents })
  }
  return projected
}

export function projectFlowProduct(row: FlowProduct) {
  const flags = new Set<string>()
  if (row.invalid_media_url === true) flags.add('invalid_media_url')
  const source = row.product_no
  const number = orderKey(source)
  const validNumber = studioOrderNumber.test(number)
  if (!validNumber) flags.add('bad_order_no')
  if (number.startsWith('YP')) flags.add('sample_yp')
  if (number.startsWith('KFJ')) flags.add('dev_kfj')
  const title = plain(row.product_name,160)
  const status = plain(row.status,100)
  if (!title) flags.add('missing_title')
  if (!status) flags.add('missing_status')
  const total = cents(row.total_price_amount)
  const paid = cents(row.total_received_amount)
  if (total === null) flags.add(row.total_price_amount == null ? 'missing_total' : 'invalid_total')
  if (total !== null && total < 0) flags.add('negative_total')
  if (paid === null) flags.add(row.total_received_amount == null ? 'missing_paid' : 'invalid_paid')
  if (paid !== null && paid < 0) flags.add('negative_paid')
  if (total !== null && total >= 0 && paid !== null && paid > total) flags.add('paid_gt_total')
  const previews = media(row.preview_urls, flags)
  const refs = media(row.reference_urls, flags)
  const cover = [...previews,...refs].find(item => item.type === 'image')
  if (!cover) flags.add('no_preview_image')
  const source_updated_at = date(row.source_updated_at)
  if (row.source_updated_at && !source_updated_at) flags.add('invalid_source_updated_at')
  return {
    source_key:'flow:new_products:' + source, flow_product_no:source,
    order_no:validNumber ? number : source.trim(), title:title || 'Custom jewelry',
    status, preview_url:cover?.url ?? null, total_cents:total !== null && total >= 0 ? total : null,
    classification:flowClassification(row), paid_cents:paid, source_updated_at, detail_json:details(row,status,flags), flags,
  }
}

export function flowClassification(row:FlowProduct) {
  function mode(value:string) {
    if (['库存品','模版标品','模板标品'].includes(value)) return 'standard'
    if (['定制品','高定品','半定品'].includes(value)) return 'bespoke'
    return null
  }
  const custom_type=row.custom_type?.trim()??''
  const compat=row.compat?.custom_type?.trim()??''
  const site=row.is_website_order_raw?.trim()
  const selected=mode(custom_type||compat)
  const conflict=!!(custom_type && compat && mode(custom_type)!==mode(compat))
  const type=flowProductType(row.product_type)
  const fulfillment_mode=type==='unknown'?null:type?.fulfillment_mode??(conflict?null:selected)
  return {product_type:type==='unknown'?'unknown':type?.product_type??null,custom_type,compat:{custom_type:compat},is_website_order_raw:row.is_website_order_raw??null,
    channel:site==='是'?'website':site==='否'?'non_website':'unknown',
    fulfillment_mode,pending:!fulfillment_mode}
}
