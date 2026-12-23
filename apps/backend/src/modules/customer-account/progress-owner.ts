import { validInvoiceEmail } from '../../lib/invoice-note'
import { CustomizationError, type Connection } from '../customization/store'
import { activeGrant, directGrant, validFlowOrder } from './flow-products-read'
import type { AdminProgressOwner, StudioOrderDetail } from '../../shared/contracts'

// Do not infer ownership from the order's raw email. Canonicalize a missing key
// using the mirror, and fail closed on contradictions instead of joining by OR.
export const progressOrders = `SELECT s.id AS staging_id,upper(btrim(s.flow_product_no)) AS flow_product_no,
  s.order_no,s.title,s.preview_url,s.detail_json->>'current_stage' AS current_stage,
  s.detail_json->'stage_updates' AS stage_updates,
  coalesce(f.flow_cus_id,g.flow_cus_id,nullif(upper(btrim(s.flow_cus_id)),'')) AS flow_cus_id,
  coalesce(f.crm_id,nullif(btrim(s.crm_id),'')) AS crm_id,
  s.linked_customer_id,lower(btrim(c.email)) AS linked_email
  FROM public.d4u_flow_order_staging s
  LEFT JOIN public.d4u_flow_customer_staging f ON f.flow_cus_id=upper(btrim(s.flow_cus_id))
  LEFT JOIN public.d4u_flow_customer_staging g ON g.crm_id=s.crm_id
  LEFT JOIN public.customer c ON c.id=s.linked_customer_id AND c.deleted_at IS NULL AND ${directGrant}
    AND (s.link_source<>'auto_email' OR lower(btrim(c.email))=s.flow_email_normalized)
  WHERE ${validFlowOrder} AND s.link_source<>'hold'
    AND f.merged_into_cus_id IS NULL AND g.merged_into_cus_id IS NULL
    AND (s.crm_id IS NULL OR f.crm_id IS NULL OR f.crm_id=s.crm_id)
    AND (s.flow_cus_id IS NULL OR g.flow_cus_id IS NULL OR g.flow_cus_id=upper(btrim(s.flow_cus_id)))`

export interface ProgressOrder extends Pick<StudioOrderDetail,'order_no'|'title'|'preview_url'|'current_stage'|'stage_updates'> {
  staging_id: string
  flow_product_no: string
  flow_cus_id: string | null
  crm_id: string | null
  linked_customer_id: string | null
  linked_email: string | null
}

export function ownerKey(row: ProgressOrder) {
  if (row.flow_cus_id) return 'cus:'+row.flow_cus_id
  if (row.crm_id) return 'crm:'+row.crm_id
  return row.linked_customer_id && row.linked_email ? 'customer:'+row.linked_customer_id : null
}

export async function progressOwner(db: Connection, orders: ProgressOrder[]): Promise<AdminProgressOwner> {
  const first = orders[0]
  const distinct = (values:(string|null)[]) => [...new Set(values.filter((v):v is string => !!v))]
  const crm = distinct(orders.map(o => o.crm_id))
  const linked = distinct(orders.map(o => o.linked_customer_id))
  if (!first || !ownerKey(first) || orders.some(o => ownerKey(o)!==ownerKey(first)) || crm.length>1)
    throw new CustomizationError(400,'CUSTOMER_MISMATCH','Select orders belonging to one verified customer')
  const owner: AdminProgressOwner = { flow_cus_id:first.flow_cus_id, crm_id:crm[0] ?? null,
    customer_id:linked.length===1 ? linked[0] : null,customer_email:null }
  const {rows:grants} = await db.query<{email:string;id:string|null;is_primary:boolean}>(`
    SELECT e.email_normalized AS email,c.id,e.is_primary
    FROM public.d4u_flow_customer_email e
    LEFT JOIN public.customer c ON c.deleted_at IS NULL AND lower(btrim(c.email))=e.email_normalized
      AND (e.linked_customer_id IS NULL OR c.id=e.linked_customer_id)
    WHERE e.flow_cus_id=$1 AND ${activeGrant}
      AND (e.linked_customer_id IS NULL OR c.id IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM public.customer other WHERE other.deleted_at IS NULL
        AND lower(btrim(other.email))=e.email_normalized AND other.id<>c.id)
    ORDER BY e.is_primary DESC,e.email_normalized,c.has_account DESC,c.id`,[owner.flow_cus_id])
  // Distinct account IDs can refer to two verified mailboxes of the same
  // Flow customer. Only the active mirror may authorize that combination.
  if (linked.length>1 && !linked.every(id=>grants.some(g=>g.id===id)))
    throw new CustomizationError(400,'CUSTOMER_MISMATCH','Conflicting customer accounts')
  const direct = linked.length===1 && orders.find(o => o.linked_email)?.linked_email
  if (direct && validInvoiceEmail(direct)) {
    const denied = await db.query(`SELECT 1 FROM public.d4u_flow_customer_email WHERE email_normalized=$1
      AND (email_status='conflict_multi_cus' OR (flow_cus_id=$2 AND email_status<>'active')
        OR (email_status='active' AND flow_cus_id IS DISTINCT FROM $2)) LIMIT 1`,[direct,owner.flow_cus_id])
    if (!denied.rows.length) owner.customer_email = direct
  }
  if (!owner.customer_email) {
    const grant = grants.find(g => validInvoiceEmail(g.email) && (owner.customer_id ? g.id===owner.customer_id : g.is_primary))
    if (grant) {
      owner.customer_email = grant.email
      owner.customer_id = grant.id
    }
  }
  return owner
}

export function assertSameOwner(link: AdminProgressOwner, current: AdminProgressOwner, charge: boolean) {
  if (link.flow_cus_id!==current.flow_cus_id || link.crm_id!==current.crm_id ||
    link.customer_id!==current.customer_id || (charge && (!link.customer_email || link.customer_email!==current.customer_email)))
    throw new CustomizationError(409,'OWNER_CHANGED','Refresh the order assignment before continuing')
}
