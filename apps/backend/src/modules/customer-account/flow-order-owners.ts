import type { Connection } from '../customization/store'

// Lock the profile before any order. The default audit value can still be 'ok'
// while a customer delta has recorded conflicts ahead of the inventory page.
export async function flowOrderOwners(db:Connection,numbers:string[]) {
  if (!numbers.length) return new Map<string,string>()
  const {rows}=await db.query<{customer_no:string,audit_status:string}>(`SELECT p.customer_no,p.audit_status FROM public.d4u_customer_profile p
    WHERE p.customer_no=ANY($1) AND p.source='legacy_flow_migration' AND p.status='active'
      AND p.audit_status IN ('ok','clean') AND p.merged_into_customer_no IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity i
        WHERE i.customer_no=p.customer_no AND i.status IN ('conflict','hold'))
    ORDER BY p.customer_no FOR SHARE`,[numbers])
  return new Map(rows.map(p=>[p.customer_no,p.audit_status]))
}

// syncOrders records the exact Flow owner even without a staging row. Keep
// explicit nulls unassigned and apply the same ambiguity rule as findOrder.
async function attachHints(db:Connection,owners:Map<string,string>,ids?:string[]) {
  if (!owners.size) return
  await db.query(`UPDATE public.d4u_order o SET customer_no=o.detail_json->>'flow_customer_no',
      version=o.version+1,updated_at=now(),detail_json=o.detail_json-'flow_customer_no'
    WHERE o.customer_no IS NULL AND o.deleted_at IS NULL AND o.origin='legacy_flow' AND NOT o.is_test
      AND o.medusa_order_id IS NULL AND jsonb_typeof(o.detail_json->'flow_customer_no')='string'
      AND o.detail_json->>'flow_customer_no'=ANY($1)
      AND ($2::text[] IS NULL OR o.id=ANY($2))
      AND NOT EXISTS (SELECT 1 FROM public.d4u_order other
        WHERE upper(btrim(other.order_no))=upper(btrim(o.order_no)) AND other.deleted_at IS NULL AND other.id<>o.id)`,
    [[...owners.keys()],ids??null])
}

// One page per successful sync checkpoint, even on an empty delta. Page the
// existing idx_d4u_order_customer null range *before* filtering JSON so denied
// rows cannot starve later pages. Keep the timestamp at PostgreSQL precision.
export async function repairFlowOrders(db:Connection) {
  const {rows:[state]}=await db.query(`SELECT last_stats->'repair_after' AS mark
    FROM public.d4u_flow_sync_state WHERE stream_key='new_products'`)
  const mark=state?.mark
  const limit=250
  // Separate seeks for timestamp ties and older rows match the mixed DESC/ASC
  // index, including bulk imports where thousands share the same created_at.
  const {rows}=await db.query<{id:string,stamp:string,no:string|null}>(`SELECT id,created_at::text stamp,
      detail_json->>'flow_customer_no' no FROM (
      (SELECT id,created_at,detail_json FROM public.d4u_order
        WHERE customer_no IS NULL AND created_at=$1::timestamptz AND id>$2
        ORDER BY customer_no,created_at DESC,id LIMIT $3)
      UNION ALL
      (SELECT id,created_at,detail_json FROM public.d4u_order
        WHERE customer_no IS NULL AND created_at<coalesce($1,'infinity')
        ORDER BY customer_no,created_at DESC,id LIMIT $3)
    ) page ORDER BY created_at DESC,id LIMIT $3`,[mark?.stamp??null,mark?.id??null,limit])
  const owners=await flowOrderOwners(db,rows.flatMap(r=>r.no?[r.no]:[]))
  await attachHints(db,owners,rows.map(r=>r.id))
  if (rows.length===limit) {
    const {stamp,id}=rows[rows.length-1]
    return {stamp,id}
  }
}

export async function attachFlowOrders(db:Connection,numbers:string[]) {
  const owners=await flowOrderOwners(db,numbers)
  await attachHints(db,owners)
  // A historical clean profile without a current owner hint is not enough
  // evidence to grant orders based solely on stale staging.
  const staged=[...owners].filter(([,audit])=>audit==='ok').map(([no])=>no)
  if (!staged.length) return
  // Prefer the exact staging lineage from backfill-order-master. An unlinked
  // number is usable only when unique on both sides, including other owners.
  // Never let old staging override an explicit later Flow removal or reassignment.
  await db.query(`WITH unowned AS MATERIALIZED (
      SELECT o.id,upper(btrim(o.order_no)) no,src.source_key,
        count(src.id) OVER (PARTITION BY o.id) sources
      FROM public.d4u_order o
      LEFT JOIN public.d4u_order_source src ON src.order_id=o.id AND src.source_system='flow_staging'
      WHERE o.origin='legacy_flow' AND o.deleted_at IS NULL AND o.customer_no IS NULL AND NOT o.is_test
        AND NOT coalesce(o.detail_json ? 'flow_customer_no',false)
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
      AND NOT coalesce(o.detail_json ? 'flow_customer_no',false)`,
    [staged])
}
