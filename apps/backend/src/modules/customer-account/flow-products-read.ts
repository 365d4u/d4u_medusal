import { customerOrderAccess } from './customer-root'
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

// Use a separate index probe per grant type. UNION deduplicates staging IDs,
// never display numbers (several pieces can have the same number).
export const validFlowOrder = `s.audit_bucket <> 'BAD_ORDER_NO'
  AND NOT (starts_with(s.flow_product_no,'TEST_WEB_') AND starts_with(s.title,'[Test]'))`

// Manual and order-number claims have independent evidence. Explicit denials
// supersede legacy email inference, including claims made before the mirror.
export const directGrant = `(s.link_source IN ('admin_manual','auto_order_no') OR
  (s.link_source='auto_email' AND NOT EXISTS (
    SELECT 1 FROM public.d4u_flow_customer_email denied
    WHERE denied.email_normalized=s.flow_email_normalized AND denied.email_status<>'active'
      AND (denied.flow_cus_id=upper(btrim(s.flow_cus_id)) OR denied.email_status='conflict_multi_cus')
  )))`

// A manual row is never overwritten by sync. Fail closed if it now collides
// with another identity or its CRM key has been reassigned.
export const activeGrant = `e.email_status='active'
  AND (e.crm_id IS NULL OR EXISTS (SELECT 1 FROM public.d4u_flow_customer_staging owner
    WHERE owner.flow_cus_id=e.flow_cus_id AND owner.crm_id=e.crm_id))
  AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email blocked
    WHERE blocked.email_normalized=e.email_normalized AND blocked.email_status='conflict_multi_cus')
  AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email other
    WHERE other.email_normalized=e.email_normalized AND other.email_status='active'
      AND (other.crm_id IS DISTINCT FROM e.crm_id OR (e.crm_id IS NULL AND other.flow_cus_id<>e.flow_cus_id)))`

const visible = `FROM public.d4u_flow_order_staging s
  WHERE ${validFlowOrder} AND s.id=ANY(ARRAY(
    WITH mailbox AS (
      SELECT $2::text AS email WHERE $2=(
        SELECT lower(btrim(email,$3)) FROM public.customer WHERE id=$1 AND deleted_at IS NULL
      )
    ), grants AS (
      SELECT e.crm_id,e.flow_cus_id FROM public.d4u_flow_customer_email e
      WHERE e.email_normalized=(SELECT email FROM mailbox) AND ${activeGrant}
    )
    SELECT s.id FROM public.d4u_flow_order_staging s
      WHERE s.linked_customer_id=$1 AND ${directGrant}
        AND (s.link_source<>'auto_email' OR s.flow_email_normalized=(SELECT email FROM mailbox))
    UNION
    SELECT id FROM public.d4u_flow_order_staging
      WHERE crm_id IN (SELECT crm_id FROM grants WHERE crm_id IS NOT NULL)
    UNION
    SELECT id FROM public.d4u_flow_order_staging
      WHERE flow_cus_id IN (SELECT flow_cus_id FROM grants WHERE crm_id IS NULL)
  ))`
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

// For migrated customers use the whole CUS family, without following a
// recycled CRM key to a different CUS. Independent claims stay account-local.
export function familyOrderGrant(nos:'$1::text[]'|'f.nos') {
  // Prefer the live Item 517 directory. A CRM reassignment must also remove
  // access via the historical copy on the profile or its merge target.
  const crm = `SELECT s.crm_id FROM public.d4u_flow_customer_staging s JOIN public.d4u_customer_profile p
      ON p.customer_no=s.flow_cus_id WHERE p.source='legacy_flow_migration' AND p.customer_no=ANY(${nos})
    UNION ALL SELECT p.crm_id FROM public.d4u_customer_profile p
      WHERE p.customer_no=ANY(${nos}) AND p.source='legacy_flow_migration' AND p.crm_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_staging c
          WHERE c.crm_id=p.crm_id OR c.flow_cus_id=ANY(${nos}))`
  return `s.link_source<>'hold' AND (
    (s.flow_cus_id=ANY(${nos}) AND EXISTS (SELECT 1 FROM public.d4u_customer_profile own
      WHERE own.customer_no=s.flow_cus_id AND own.source='legacy_flow_migration') AND (s.crm_id IS NULL OR s.crm_id=ANY(ARRAY(${crm}))))
    OR (s.flow_cus_id IS NULL AND s.crm_id=ANY(ARRAY(${crm})))
  )`
}

async function orderScope(db:Connection,id:string,email:string|null) {
  const root = await customerOrderAccess(db,id,email)
  if (root===undefined) return {sql:visible,params:[id,email,mailboxWhitespace]}
  if (!root) return null
  return {
    sql:`FROM public.d4u_flow_order_staging s WHERE ${validFlowOrder}
      AND (${familyOrderGrant('$1::text[]')} OR (s.linked_customer_id=$2 AND ${directGrant}
        AND (s.link_source<>'auto_email' OR (s.flow_email_normalized=$3 AND NOT EXISTS (
          SELECT 1 FROM public.d4u_customer_profile p WHERE p.customer_no=s.flow_cus_id)))))`,
    params:[root.all_customer_nos,id,email],
  }
}

export async function mirrorRows(db: Connection, customerId: string, email: string | null) {
  const scope = await orderScope(db,customerId,email)
  if (!scope) return []
  return (await db.query<SummaryRow>(`SELECT ${columns} ${scope.sql}
    ORDER BY coalesce(source_updated_at,created_at) DESC,id`,scope.params)).rows
}

export async function mirrorDetail(db: Connection, customerId: string, email: string | null, key: string):
  Promise<StudioOrderDetail | null> {
  const scope = await orderScope(db,customerId,email)
  if (!scope) return null
  const column = studioDetailKey.test(key) ? 'id' : 'order_no'
  const { rows: [row] } = await db.query<SummaryRow & {detail_json: Partial<StudioOrderDetail>, product:string}>(
    `SELECT ${columns},detail_json,upper(btrim(flow_product_no)) AS product
      ${scope.sql} AND ${column}=$4 ORDER BY id LIMIT 1`,
    [...scope.params,key])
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
