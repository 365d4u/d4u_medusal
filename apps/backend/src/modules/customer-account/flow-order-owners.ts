import type { Connection } from '../customization/store'

// Lock the profile before any order. The default audit value can still be 'ok'
// while a customer delta has recorded conflicts ahead of the inventory page.
export async function flowOrderOwners(db:Connection,numbers:string[]) {
  if (!numbers.length) return new Set<string>()
  const {rows}=await db.query<{customer_no:string}>(`SELECT p.customer_no FROM public.d4u_customer_profile p
    WHERE p.customer_no=ANY($1) AND p.source='legacy_flow_migration' AND p.status='active'
      AND p.audit_status='ok' AND p.merged_into_customer_no IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity i
        WHERE i.customer_no=p.customer_no AND i.status IN ('conflict','hold'))
    ORDER BY p.customer_no FOR SHARE`,[numbers])
  return new Set(rows.map(p=>p.customer_no))
}

export async function attachFlowOrders(db:Connection,numbers:string[]) {
  const owners=await flowOrderOwners(db,numbers)
  if (!owners.size) return
  // Prefer the exact staging lineage from backfill-order-master. An unlinked
  // number is usable only when unique on both sides, including other owners.
  // Never let old staging override an explicit later Flow removal or reassignment.
  await db.query(`WITH unowned AS MATERIALIZED (
      SELECT o.id,upper(btrim(o.order_no)) no,src.source_key,
        count(src.id) OVER (PARTITION BY o.id) sources
      FROM public.d4u_order o
      LEFT JOIN public.d4u_order_source src ON src.order_id=o.id AND src.source_system='flow_staging'
      WHERE o.origin='legacy_flow' AND o.deleted_at IS NULL AND o.customer_no IS NULL AND NOT o.is_test
    ), candidates AS (
      SELECT u.id,upper(btrim(s.flow_cus_id)) customer_no
      FROM unowned u JOIN public.d4u_flow_order_staging s ON s.id=u.source_key
      WHERE u.sources=1
      UNION ALL
      SELECT u.id,min(upper(btrim(s.flow_cus_id))) customer_no
      FROM unowned u JOIN public.d4u_flow_order_staging s ON upper(btrim(s.order_no))=u.no
      LEFT JOIN public.d4u_order_source src ON src.source_system='flow_staging' AND src.source_key=s.id
      WHERE u.sources=0 AND NOT EXISTS (SELECT 1 FROM public.d4u_order other
        WHERE upper(btrim(other.order_no))=u.no AND other.deleted_at IS NULL AND other.id<>u.id)
      GROUP BY u.id HAVING count(*)=1 AND count(src.id)=0
    )
    UPDATE public.d4u_order o SET customer_no=c.customer_no,version=o.version+1,updated_at=now(),
      detail_json=o.detail_json-'flow_customer_no'
    FROM candidates c WHERE o.id=c.id AND c.customer_no=ANY($1)
      AND o.origin='legacy_flow' AND o.deleted_at IS NULL AND o.customer_no IS NULL AND NOT o.is_test
      AND (NOT coalesce(o.detail_json ? 'flow_customer_no',false) OR o.detail_json->>'flow_customer_no'=c.customer_no)`,
    [[...owners]])
}
