import type { Connection } from '../customization/store'
import type { AccountDatabase } from './database'
import { customerChatAccess } from './customer-root'

type Actor = { id:string; email:string }

export function validCrmId(id:unknown): id is string {
  return typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n
}

// null is a denial. Only a positive decision with no local ID may use Flow.
async function decision(db:Connection, {id,email}:Actor, candidate?:string) {
  const root = await customerChatAccess(db,id,email)
  if (root === null) return null
  const family = root?.all_customer_nos ?? []
  // A resolved C1 conflict leaves same-mailbox tombstones on the losing CUS
  // and stale C1_MULTI_CUS rows in d4u_flow_order_staging. Never ignore a
  // revocation inside the family, a reused ID on another email, or a stale
  // C1_MULTI_CUS row unless the live master tables uniquely resolve this
  // mailbox to an active ok/clean CUS.
  const {rows:[guard]} = await db.query(`
    SELECT EXISTS (SELECT 1 FROM public.d4u_customer_identity
      WHERE (email_normalized=$1 OR medusa_customer_id=$2)
        AND (status<>'active' OR NOT customer_no=ANY($3) OR email_normalized<>$1)
        AND NOT (cardinality($3)>0 AND status='revoked' AND email_normalized=$1
          AND NOT customer_no=ANY($3))) OR
      EXISTS (SELECT 1 FROM public.d4u_customer_profile
        WHERE primary_medusa_customer_id=$2 AND NOT customer_no=ANY($3)) OR
      EXISTS (SELECT 1 FROM public.d4u_flow_customer_email
        WHERE linked_customer_id=$2 AND email_normalized<>$1) OR
      EXISTS (SELECT 1 FROM public.d4u_flow_customer_email
        WHERE email_normalized=$1
          AND NOT (cardinality($3)>0 AND email_status='revoked' AND NOT flow_cus_id=ANY($3))
          AND (email_status<>'active' OR
          (linked_customer_id IS NOT NULL AND linked_customer_id<>$2))) AS denied,
      EXISTS (SELECT 1 FROM public.d4u_flow_order_staging
        WHERE flow_email_normalized=$1 AND audit_bucket='C1_MULTI_CUS') AS staging_c1,
      (SELECT count(*)::int FROM public.d4u_customer_identity
        WHERE email_normalized=$1 AND status='active' AND customer_no=ANY($3)) AS active_identities`,[email,id,family])
  if (guard.denied) return null
  if (guard.staging_c1 && (!root || !family.length || guard.active_identities!==1)) return null

  // mergeCustomerProfiles rejects differing IDs and transfers the sole ID to
  // the root. Accept a retained child ID only if the entire family agrees.
  const {rows:profiles} = await db.query(`
    SELECT p.customer_no,p.crm_id,p.primary_medusa_customer_id,p.status,p.audit_status,p.merged_into_customer_no,
      EXISTS (SELECT 1 FROM public.d4u_customer_profile child
        WHERE child.merged_into_customer_no=p.customer_no AND NOT child.customer_no=ANY($1)) AS truncated,
      EXISTS (SELECT 1 FROM public.d4u_customer_identity i WHERE i.customer_no=p.customer_no
        AND (i.status IN ('conflict','hold','pending') OR
          (i.status='active' AND NOT i.email_normalized=ANY($2)))) AS unsafe
    FROM public.d4u_customer_profile p WHERE p.customer_no=ANY($1)`,[family,root?.active_emails ?? []])
  const allowedRootAudit = guard.staging_c1 ? ['ok','clean'] : ['ok','clean','no_email','bad_email']
  if (profiles.length!==family.length || profiles.some(p=>p.truncated || p.unsafe ||
    !(p.customer_no===root?.root_customer_no ? allowedRootAudit : ['ok','clean','no_email','bad_email']).includes(p.audit_status) ||
    (p.customer_no===root?.root_customer_no ? p.status!=='active' || p.merged_into_customer_no!==null
      : p.status!=='merged' || !family.includes(p.merged_into_customer_no)))) return null
  const ids = new Set(profiles.map(p=>p.crm_id).filter(value=>value!==null))
  const [local] = ids
  if (ids.size>1 || (ids.size && !validCrmId(local))) return null
  const crm = local ?? candidate ?? null
  const rootProfile = profiles.find(p=>p.customer_no===root?.root_customer_no)
  const authoritativeMaster = Boolean(
    root &&
    family.length > 0 &&
    rootProfile &&
    rootProfile.status === 'active' &&
    rootProfile.merged_into_customer_no === null &&
    ['ok','clean'].includes(rootProfile.audit_status) &&
    local &&
    rootProfile.crm_id === local &&
    guard.active_identities === 1 &&
    (root.active_medusa_customer_ids.includes(id) || rootProfile.primary_medusa_customer_id === id)
  )
  // Restrict the mirror read to indexed lookups. A Flow result must not
  // grant an ID already assigned to a different local family. When the live
  // master profile uniquely binds crm_id on an active ok/clean root CUS for
  // this medusa_customer_id, stale crm_id mappings left in legacy Flow mirror
  // tables must not deny access, while any rival profile or Flow clear still fails closed.
  const {rows:[mirror]} = await db.query(`
    WITH mailbox AS (
      SELECT flow_cus_id,crm_id FROM public.d4u_flow_customer_email WHERE email_normalized=$2 AND email_status<>'revoked'
    ), relevant AS (
      SELECT unnest($1::text[]) AS flow_cus_id
      UNION SELECT flow_cus_id FROM mailbox
      UNION SELECT flow_cus_id FROM public.d4u_flow_customer_staging WHERE crm_id=$3
    )
    SELECT EXISTS (SELECT 1 FROM public.d4u_flow_customer_staging WHERE flow_cus_id=ANY($1)) AS has_staging,
      ARRAY(SELECT DISTINCT s.crm_id FROM relevant
      JOIN public.d4u_flow_customer_staging s USING(flow_cus_id) WHERE s.crm_id IS NOT NULL) AS ids,
      EXISTS (SELECT 1 FROM public.d4u_customer_profile
        WHERE (crm_id=$3 OR customer_no IN (SELECT flow_cus_id FROM mailbox))
          AND NOT customer_no=ANY($1)) AS rival_profile,
      EXISTS (SELECT 1 FROM public.d4u_flow_customer_staging s
        WHERE s.flow_cus_id=ANY($1) AND s.audit_status NOT IN ('ok','no_email','bad_email')) AS family_staging_conflict,
      EXISTS (SELECT 1 FROM relevant JOIN public.d4u_flow_customer_staging s USING(flow_cus_id)
        LEFT JOIN mailbox m USING(flow_cus_id)
        WHERE s.audit_status NOT IN ('ok','no_email','bad_email')
          OR (s.merged_into_cus_id IS NOT NULL AND NOT s.merged_into_cus_id=ANY($1))
          OR ($3 IS NOT NULL AND s.crm_id IS NOT NULL AND s.crm_id<>$3)
          OR (m.crm_id IS NOT NULL AND m.crm_id IS DISTINCT FROM s.crm_id)
          OR (NOT s.flow_cus_id=ANY($1) AND (cardinality($1)>0 OR m.flow_cus_id IS NULL)))
      AS mirror_denied`,[family,email,crm])
  const trustedMaster = authoritativeMaster && !mirror.rival_profile && !mirror.family_staging_conflict
  // A live directory row takes precedence even when Flow has cleared its ID.
  if (local && mirror.has_staging && (trustedMaster ? !mirror.ids.length : !mirror.ids.includes(local))) return null
  if (mirror.rival_profile || (!trustedMaster && (mirror.mirror_denied || mirror.ids.length>1 || mirror.ids.some((value:string)=>!validCrmId(value))))) return null
  return {local:local ?? null, cus:root?.root_customer_no ?? null, mirrored:mirror.ids.length>0,
    cleared:mirror.has_staging && !mirror.ids.length, scope:JSON.stringify([root?.root_customer_no,root?.version,family,local])}
}

// A signed CRM callback supplies the candidate directly. Still apply the
// same local identity, merged-family, and mirror vetoes as the chat reader.
export async function matchesCrmOwner(db:Connection, actor:Actor, crmId:string) {
  const owner = await decision(db,actor,crmId)
  return !!owner && (!owner.local || owner.local===crmId)
}

async function resolveChatOwner(db:AccountDatabase, actor:Actor, flow:(email:string)=>Promise<string|null>, allowNew:boolean) {
  // Never keep a database connection across the remote lookup or CRM read.
  const check = (candidate?:string) => db.run(work=>work.transaction(async tx=>{
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    return decision(tx,actor,candidate)
  }))
  const initial = await check()
  if (!initial || (allowNew && initial.cleared)) return null
  const crm_id = initial.local ?? await flow(actor.email)
  // A conflict, an unavailable lookup and an explicitly empty directory are distinct.
  if (!validCrmId(crm_id) && !(allowNew && crm_id===null && !initial.mirrored)) return null
  const current = async () => {
    const next = await check(crm_id ?? undefined)
    return next?.scope===initial.scope && (!allowNew || !next.cleared) && (crm_id!==null || !next.mirrored)
  }
  if (!initial.local && !await current()) return null
  return {crm_id,current,cus_code:initial.cus}
}

export async function chatOwner(db:AccountDatabase, actor:Actor, flow:(email:string)=>Promise<string|null>) {
  const owner = await resolveChatOwner(db,actor,email=>flow(email).catch(()=>null),false)
  return owner?.crm_id ? {crm_id:owner.crm_id,current:owner.current} : null
}

// Live Chat has no remote identity lookup. An uncertain local match grants no history.
export async function localChatDecision(tx:Connection, actor:Actor) {
  const result = await decision(tx,actor)
  if (!result || result.cleared || (!result.local && result.mirrored)) return null
  return result
}

export async function resolveLocalChatOwner(db:AccountDatabase, actor:Actor) {
  const result = await db.run(work=>work.transaction(async tx=>{
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    return localChatDecision(tx,actor)
  }))
  if (!result) return null
  return {crm_id:result.local,cus_code:result.local ? result.cus : null}
}
