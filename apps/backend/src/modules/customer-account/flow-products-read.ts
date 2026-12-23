import { orderKey } from '../../adapters/flow-studio-orders'
import { paidProductOrdersQuery } from '../../adapters/order-center-query'
import type { Connection } from '../customization/store'
import { studioDetailKey, type NativeProductOrder, type OrderKind, type StudioOrder, type StudioOrderDetail } from '../../shared/contracts'
import type { AccountWork } from './database'
import { storedFlowDetail, type StageMediaRow } from './flow-order-staging-projection'
import { mailboxWhitespace } from './flow-customer-candidates'

type SummaryRow = Omit<StudioOrder, 'paid_cents' | 'total_cents'> & {
  id: string
  native_order_id: string | null
  total_cents: string | null
  paid_cents: string | null
}

// Both import paths, including B3_CLEAN, persist the verified normalized
// mailbox. Manual and order-based links have independent ownership evidence.
const visible = `FROM public.d4u_flow_order_staging
  WHERE linked_customer_id=$1 AND link_source IN ('auto_email','auto_order_no','admin_manual')
    AND (link_source <> 'auto_email' OR (flow_email_normalized=$2 AND $2=(
      SELECT lower(btrim(email,$3)) FROM public.customer WHERE id=$1 AND deleted_at IS NULL
    )))`
const columns = 'id,order_no,title,status,preview_url,total_cents,paid_cents,native_order_id'
export const mirrorListSql = `SELECT ${columns} ${visible} ORDER BY coalesce(source_updated_at,created_at) DESC,id`

function amount(raw: string | null) {
  return raw !== null && Number.isSafeInteger(Number(raw)) ? Number(raw) : null
}

function summary(row: SummaryRow): StudioOrder {
  return { detail_key: row.id, order_no: row.order_no, title: row.title,
    status: /\p{Script=Han}/u.test(row.status) ? '' : row.status,
    preview_url: row.preview_url, total_cents: amount(row.total_cents), paid_cents: amount(row.paid_cents) }
}

export async function mirrorRows(db: Connection, customerId: string, email: string | null) {
  return (await db.query<SummaryRow>(mirrorListSql, [customerId, email, mailboxWhitespace])).rows
}

export async function mirrorDetail(db: Connection, customerId: string, email: string | null, key: string):
  Promise<StudioOrderDetail | null> {
  const column = studioDetailKey.test(key) ? 'id' : 'order_no'
  const { rows: [row] } = await db.query<SummaryRow & {detail_json: Partial<StudioOrderDetail>, product:string}>(
    `SELECT ${columns},detail_json,upper(btrim(flow_product_no)) AS product
      ${visible} AND ${column}=$4 ORDER BY id LIMIT 1`,
    [customerId, email, mailboxWhitespace, key])
  if (!row) return null
  // A pending upload may predate the order. Never expose it to two pieces whose
  // normalized product numbers collide. Already linked media stays on its piece.
  const { rows: media } = await db.query<StageMediaRow>(
    `SELECT gallery_kind,media_url FROM public.d4u_flow_order_stage_media
      WHERE flow_product_no=$1 AND is_visible=true
        AND (staging_id=$2 OR (staging_id IS NULL AND NOT EXISTS (
          SELECT 1 FROM public.d4u_flow_order_staging WHERE upper(btrim(flow_product_no))=$1 AND id<>$2
        )))
      ORDER BY gallery_kind,captured_at NULLS FIRST,sort_order,length(source_report_id),source_report_id,id`,
    [row.product,row.id])
  const order = summary(row)
  const { total_cents, paid_cents } = order
  return { ...order, ...storedFlowDetail(row.detail_json, media),
    balance_cents: total_cents !== null && total_cents > 0 && paid_cents !== null
      ? Math.max(0, total_cents - paid_cents) : null,
  }
}

type ProductReader = Connection & Pick<AccountWork, 'prepared'>

async function paidOrders(db: ProductReader, customerId: string, kinds: OrderKind[]) {
  if (!kinds.some(k => k === 'standard' || k === 'custom')) return []
  // Most historical customers have no Medusa orders. Avoid planning the ledger in that case.
  const { rows } = await db.query(`SELECT 1 FROM "order" WHERE customer_id=$1 AND deleted_at IS NULL
    AND NOT is_draft_order AND status IS DISTINCT FROM 'draft' LIMIT 1`, [customerId])
  if (!rows.length) return []
  const { sql, params } = paidProductOrdersQuery(customerId, kinds)
  // Reuse PostgreSQL's ledger plan, never a customer's results or grants.
  const result = db.prepared
    ? await db.prepared<NativeProductOrder>('d4u-paid-products-v1', sql, params)
    : await db.query<NativeProductOrder>(sql, params)
  return result.rows.map(row => ({ ...row, title: row.title || (row.order_kind === 'custom' ? 'Custom jewelry' : 'Standard order'),
    net_minor: Number(row.net_minor) }))
}

export async function mirrorProducts(db: ProductReader, customerId: string, email: string | null, kinds: OrderKind[]) {
  const rows = await mirrorRows(db, customerId, email)
  const ids = new Set(rows.map(row => row.native_order_id).filter(Boolean))
  const numbers = new Set(rows.map(row => orderKey(row.order_no)))
  const native_orders = (await paidOrders(db, customerId, kinds))
    .filter(order => !ids.has(order.order_id) && !numbers.has(orderKey(order.order_no)))
  return { orders: rows.map(summary), native_orders, count: rows.length }
}

// Compare a multiset of display numbers so additional pieces register as differences.
export function shadowProducts(direct: StudioOrder[], started: number, load: () => Promise<{order_no: string}[]>) {
  const direct_ms = Math.round(performance.now() - started)
  setImmediate(async () => {
    const start = performance.now()
    try {
      const mirror = await load()
      const counts = new Map<string, number>()
      for (const { order_no } of direct) counts.set(order_no, (counts.get(order_no) ?? 0) + 1)
      let shared = 0
      for (const { order_no } of mirror) {
        const remaining = counts.get(order_no) ?? 0
        if (remaining) { shared++; counts.set(order_no, remaining - 1) }
      }
      console.info('Flow Products shadow', { direct_count: direct.length, mirror_count: mirror.length,
        only_in_direct_count: direct.length - shared, only_in_mirror_count: mirror.length - shared,
        direct_ms, mirror_ms: Math.round(performance.now() - start) })
    } catch { console.warn('Flow Products shadow unavailable') }
  })
}
