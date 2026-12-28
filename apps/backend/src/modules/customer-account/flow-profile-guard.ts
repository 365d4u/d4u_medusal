import type { Connection } from '../customization/store'

// Guard both the incoming number and any existing merge chain. A Flow
// descendant of a locally owned profile must not grant access via its root.
export async function blockedFlowProfiles(db:Connection,numbers:string[],crmIds:string[]=[]) {
  if (!numbers.length && !crmIds.length) return {numbers:new Set<string>(),crmIds:new Set<string>()}
  const {rows}=await db.query<{customer_no:string,crm_id:string|null}>(`WITH RECURSIVE lineage AS (
      SELECT customer_no member,customer_no,merged_into_customer_no,source,crm_id
      FROM public.d4u_customer_profile WHERE customer_no=ANY($1) OR crm_id=ANY($2)
      UNION
      SELECT l.member,p.customer_no,p.merged_into_customer_no,p.source,p.crm_id
      FROM lineage l JOIN public.d4u_customer_profile p ON p.customer_no=l.merged_into_customer_no
    ) SELECT member customer_no,crm_id FROM lineage WHERE source IS DISTINCT FROM 'legacy_flow_migration'`,
    [numbers,crmIds])
  if (rows.length) console.warn({event:'blocked_non_flow_profile',count:rows.length})
  return {numbers:new Set(rows.map(p=>p.customer_no)),crmIds:new Set(rows.map(p=>p.crm_id).filter(Boolean))}
}
