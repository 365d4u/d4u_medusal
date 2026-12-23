import { randomBytes } from 'node:crypto'
import { z } from '@medusajs/framework/zod'
import { orderProgressFocusStages, studioOrderNumber, type OrderProgressFocusStage,
  type OrderProgressTrackResponse, type StudioOrderDetail } from '../../shared/contracts/studio-order'
import type { Connection } from '../customization/store'
import { sha256 } from '../payment-shared/security'
import { storedFlowDetail, studioMedia } from './flow-order-staging-projection'
import { visibleStageMedia } from './flow-products-read'

export const progressInput = z.object({
  product_no: z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f\x7f-\x9f]+$/).toUpperCase(),
  focus_stage: z.enum(orderProgressFocusStages).optional(),
  ttl_days: z.number().int().min(1).max(365).default(90),
  created_by: z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f]+$/).optional(),
  create_short_link: z.boolean().optional(),
}).strict()
type Input = z.infer<typeof progressInput>

function checkedOrigin(value: string, internal = false) {
  const url = new URL(value)
  const local = internal && url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)
  if ((!local && url.protocol !== 'https:') || url.href !== url.origin + '/') throw new Error('Invalid origin')
  return url.origin
}

async function shorten(api: string, secret: string, input: Input, id: string, target_url: string) {
  const response = await fetch(checkedOrigin(api, true) + '/api/links', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(5000),
    headers:{ 'Content-Type':'application/json', 'X-Shortlink-Api-Token':secret },
    body:JSON.stringify({ target_url, ttl_days:input.ttl_days, entity_type:'order_progress',
      entity_ref:input.product_no, created_by:input.created_by, idempotency_key:id }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Shortlink failed')
  }
  const result = await response.json() as { short_url?: unknown }
  if (typeof result?.short_url !== 'string') throw new Error('Missing short URL')
  const url = new URL(result.short_url)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !/^\/p\/[A-Za-z0-9]{8}$/.test(url.pathname)) throw new Error('Invalid short URL')
  return url.href
}

const byProduct = 'FROM public.d4u_flow_order_staging WHERE upper(btrim(flow_product_no))=$1 LIMIT 2'

export async function issueProgress(db: Connection, input: Input) {
  const { rows } = await db.query('SELECT id ' + byProduct, [input.product_no])
  if (!rows.length) return { status:404, body:{ code:'PRODUCT_NOT_FOUND' } }
  if (rows.length !== 1) return { status:409, body:{ code:'AMBIGUOUS_PRODUCT' } }

  const id = 'OPL_' + randomBytes(16).toString('hex')
  const token = 'pt_' + randomBytes(32).toString('base64url')
  const origin = checkedOrigin(process.env.STOREFRONT_PUBLIC_ORIGIN || 'https://www.365d4u.com')
  const track_url = origin + '/track/' + token
  const api = process.env.SHORTLINK_API_URL?.trim()
  const secret = process.env.SHORTLINK_API_TOKEN?.trim()
  let short_url: string | undefined
  if (input.create_short_link !== false && api && secret) {
    try {
      short_url = await shorten(api, secret, input, id, track_url)
    } catch {
      if (input.create_short_link) return { status:502, body:{ code:'SHORTLINK_CREATE_FAILED' } }
    }
  }

  // Activate only after required shortening succeeds. Never leave a live bearer on a failed request.
  const { rows:[link] } = await db.query<{expires_at:Date}>(`INSERT INTO public.d4u_order_progress_link
    (id,token_hash,flow_product_no,focus_stage,expires_at,created_by)
    VALUES ($1,$2,$3,$4,now()+$5::int*interval '24 hours',$6) RETURNING expires_at`,
  [id,sha256(token),input.product_no,input.focus_stage ?? null,input.ttl_days,input.created_by ?? null])
  return { status:201, body:{ id, track_url, expires_at:link.expires_at.toISOString(), ...(short_url && {short_url}) } }
}

type ProgressLink = { flow_product_no:string, focus_stage:OrderProgressFocusStage|null, expires_at:Date, expired:boolean }
type StageRow = Pick<StudioOrderDetail, 'order_no'|'title'|'status'|'preview_url'|'current_stage'|'stage_updates'> & { id:string }

// Product titles and status labels may contain free-form notes. Publish only known labels.
const titlePattern = /^(?:custom |engagement |wedding |diamond |gold |silver )?(?:jewelry|ring|band|necklace|bracelet|pendant|earrings?)$/i
const statusPattern = /^(flat design|3d design|in production|production preparation|making (wax|casting) mold|quality check|ready for shipment|shipping in progress|delivered)$/i
const cdn = 'https://img.3654u.top/'

export async function resolveProgress(db: Connection, token: string): Promise<OrderProgressTrackResponse> {
  const { rows:[link] } = await db.query<ProgressLink>(`SELECT flow_product_no,focus_stage,expires_at,
    revoked_at IS NOT NULL OR expires_at<=now() AS expired FROM public.d4u_order_progress_link
    WHERE token_hash=$1`, [sha256(token)])
  if (!link) return { status:'not_found' }
  if (link.expired) return { status:'expired' }
  const { rows } = await db.query<StageRow>(`SELECT id,order_no,title,status,preview_url,
    detail_json->>'current_stage' AS current_stage,detail_json->'stage_updates' AS stage_updates ` + byProduct,
  [link.flow_product_no])
  if (rows.length !== 1) return { status:'not_found' }
  const row = rows[0]
  const media = await visibleStageMedia(db, link.flow_product_no, row.id)
  // Do not merge historical JSON galleries: a hidden Croper asset could still be in a snapshot.
  const detail = storedFlowDetail({current_stage:row.current_stage,stage_updates:row.stage_updates},
    media.filter(item => item.media_url.startsWith(cdn)))
  const preview = studioMedia(row.preview_url)
  const galleries = detail.galleries.flatMap(({kind,media}) =>
    kind === 'sketch' || kind === 'cad' || kind === 'wax' || kind === 'casting' ? [{kind,media}] : [])
  return { status:'active', focus_stage:link.focus_stage, expires_at:link.expires_at.toISOString(), order:{
    order_no:studioOrderNumber.test(row.order_no) ? row.order_no : '',
    title:titlePattern.test(row.title) ? row.title : 'Custom jewelry',
    status:statusPattern.test(row.status) ? row.status : '',
    current_stage:detail.current_stage, stage_updates:detail.stage_updates,
    preview_url:preview?.type === 'image' && preview.url.startsWith(cdn) ? preview.url : null,
    galleries,
  } }
}
