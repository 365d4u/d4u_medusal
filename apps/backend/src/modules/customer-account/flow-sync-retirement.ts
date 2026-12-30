import { randomBytes } from 'node:crypto'
import type { Connection } from '../customization/store'
import { inspectFlowEmail,mailboxWhitespace } from './flow-customer-candidates'
import { promoteFlowOwners,refreshFlowAudit } from './flow-sync-conflicts'
import { silentShell } from './flow-sync-shells'
import { lockAccountOwners,lockNativeOwners } from './silent-accounts'

type Claim={flow_cus_id:string,email_normalized:string,conflict:boolean}
type Shell={key:string,prior:string,email:string,id:string|null,target:string|null,safe:boolean|null}

// A delete can carry no addresses. Lock the stored mailboxes together with
// the incoming ones, before taking any profile locks.
export async function lockFlowAccounts(db:Connection,retiring:string[]|null,incoming:string[],apply=true,active:string[]=[]) {
  if (apply) {
    await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('d4u-flow:customer-mirror',0))")
    await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('d4u:customer-backfill',0))")
  }
  const {rows}=await db.query<{email:string}>(`SELECT i.email_normalized email
    FROM public.d4u_customer_identity i JOIN public.d4u_customer_profile p USING(customer_no)
    WHERE i.status='active' AND (p.customer_no=ANY($1::text[]) OR ($1 IS NULL AND p.status IN ('hold','merged')))`,[retiring])
  // A merge target or live claimant can arrive on a later delta page.
  // Never retry ordinary operator revocations or move an existing live grant.
  const pending=active.length?(await db.query<{email:string,target:string|null}>(`SELECT DISTINCT
      i.email_normalized email,p.merged_into_customer_no target
    FROM public.d4u_customer_identity i JOIN public.d4u_customer_profile p USING(customer_no)
    WHERE i.status='revoked' AND i.source='flow_shell_retired' AND p.status IN ('hold','merged')
      AND (i.email_normalized=ANY($1) OR p.merged_into_customer_no=ANY($2))
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity live
        WHERE live.email_normalized=i.email_normalized AND live.status='active')`,[incoming,active])).rows:[]
  const emails=[...new Set([...incoming,...rows.map(r=>r.email),...pending.map(r=>r.email)])].sort()
  const state=await lockAccountOwners(db,emails,[],apply)
  if (apply) await lockNativeOwners(db,state.owners.map(o=>o.id))
  return {...state,emails,pending}
}

export async function retireFlowShells(db:Connection,state:Awaited<ReturnType<typeof lockFlowAccounts>>,
  retiring:string[]|null,claims:Claim[],apply:boolean,ordered:string[]=[],vetoes:string[]=[]) {
  if (apply) {
    await db.query(`SELECT customer_no FROM public.d4u_customer_profile WHERE
      (status IN ('hold','merged') AND ($1::text[] IS NULL OR customer_no=ANY($1)))
      OR customer_no IN (SELECT flow_cus_id FROM public.d4u_flow_customer_email WHERE email_normalized=ANY($2)
        UNION SELECT merged_into_customer_no FROM public.d4u_customer_profile WHERE status='merged'
          AND ($1 IS NULL OR customer_no=ANY($1)))
      OR customer_no=ANY($3) ORDER BY customer_no FOR UPDATE`,[retiring,state.emails,claims.map(c=>c.flow_cus_id)])
    await db.query(`SELECT id FROM public.d4u_customer_identity WHERE email_normalized=ANY($1)
      ORDER BY customer_no,id FOR UPDATE`,[state.emails])
  }
  const {rows}=await db.query<Shell>(`SELECT old.id key,r.*,p.merged_into_customer_no target,
      (p.source='legacy_flow_migration' AND p.audit_status IN ('ok','clean','no_email','conflict_multi_cus')
      AND old.source IN ('flow','legacy_flow_migration','flow_reconciled') AND old.verified_at IS NULL
      AND r.email=ANY($3) AND NOT r.prior=ANY($4)
      AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email e
        WHERE (e.id=old.source_id AND e.source='admin_manual') OR
          (e.flow_cus_id=r.prior AND e.email_normalized=r.email AND (e.source<>'flow_sync'
            OR e.email_status NOT IN ('active','conflict_multi_cus')
            OR (e.linked_customer_id IS NOT NULL AND e.linked_customer_id IS DISTINCT FROM r.id))))
      AND NOT EXISTS (SELECT 1 FROM public.customer other WHERE lower(btrim(other.email,$2))=r.email
        AND other.id IS DISTINCT FROM r.id AND other.deleted_at IS NULL)
      AND (p.primary_medusa_customer_id IS NULL OR EXISTS (SELECT 1 FROM public.d4u_customer_identity own
        WHERE own.customer_no=r.prior AND own.status='active' AND own.medusa_customer_id=p.primary_medusa_customer_id))
      AND ${silentShell}) safe
    FROM public.d4u_customer_profile p JOIN public.d4u_customer_identity old USING(customer_no)
    CROSS JOIN LATERAL (SELECT old.customer_no prior,old.email_normalized email,old.medusa_customer_id id) r
    LEFT JOIN public.customer c ON c.id=r.id
    WHERE p.status IN ('hold','merged') AND old.status='active'
      AND ($1::text[] IS NULL OR p.customer_no=ANY($1))`,[retiring,mailboxWhitespace,state.emails,ordered])
  // A verified sibling makes the entire profile ineligible.
  const blocked=new Set(rows.filter(r=>!r.safe).map(r=>r.prior))
  const safe=rows.filter(r=>!blocked.has(r.prior))
  const summary={scanned:rows.length,profiles:new Set(rows.map(r=>r.prior)).size,eligible:safe.length,
    blocked:rows.length-safe.length,changed:0,restored:0}
  if (!apply || (!safe.length && !state.pending.length)) return {...summary,winners:[] as string[]}
  if (safe.length) await revokeShells(db,safe)
  const candidates=[...safe,...state.pending]
  const restored=await restoreOwners(db,state,candidates,claims,vetoes)
  return {...summary,changed:safe.length,restored:restored.length,winners:[...new Set(restored)]}
}

async function revokeShells(db:Connection,safe:Shell[]) {
  // Preserve source_id. The distinct retirement source keeps operator revocations
  // out of the worker's next complete directory lookup.
  const changed=await db.query(`UPDATE public.d4u_customer_identity SET status='revoked',source='flow_shell_retired',
    is_primary=false,updated_at=now() WHERE id=ANY($1) AND status='active' RETURNING id`,[safe.map(r=>r.key)])
  if (changed.rows.length!==safe.length) throw new Error('Incomplete Flow shell retirement')
  await db.query(`UPDATE public.d4u_flow_customer_email e SET email_status='revoked',is_primary=false,
      snapshot_at=now(),updated_at=now() FROM public.d4u_customer_identity i
    WHERE i.id=ANY($1) AND e.flow_cus_id=i.customer_no AND e.email_normalized=i.email_normalized
      AND e.source='flow_sync' AND e.email_status IN ('active','conflict_multi_cus')`,[safe.map(r=>r.key)])
  await db.query(`UPDATE public.d4u_customer_profile SET primary_medusa_customer_id=NULL,version=version+1,updated_at=now()
    WHERE customer_no=ANY($1) AND primary_medusa_customer_id IS NOT NULL`,[safe.map(r=>r.prior)])
}

async function restoreOwners(db:Connection,state:Awaited<ReturnType<typeof lockFlowAccounts>>,
  candidates:{email:string,target:string|null}[],claims:Claim[],vetoes:string[]) {
  const {rows:mirrors}=await db.query<Claim>(`SELECT e.flow_cus_id,e.email_normalized,false conflict
    FROM public.d4u_flow_customer_email e JOIN public.d4u_customer_profile p ON p.customer_no=e.flow_cus_id
    WHERE e.email_normalized=ANY($1) AND e.email_status='active' AND e.source='flow_sync'
      AND p.status='active' AND p.source='legacy_flow_migration'`,[candidates.map(r=>r.email)])
  const evidence=new Map<string,Set<string>>()
  const denied=new Set(vetoes)
  for (const {email,target} of candidates) {
    const owners=evidence.get(email)??new Set<string>()
    if (target) owners.add(target)
    evidence.set(email,owners)
  }
  for (const c of [...claims,...mirrors]) {
    if (c.conflict) denied.add(c.email_normalized)
    evidence.get(c.email_normalized)?.add(c.flow_cus_id)
  }
  const unique=[...evidence].flatMap(([email,owners])=>{
    if (denied.has(email) || inspectFlowEmail(email).email!==email) return []
    if (owners.size!==1) return []
    return [{email,cus:[...owners][0],key:'CID_'+randomBytes(16).toString('hex').toUpperCase()}]
  })
  if (!unique.length) return []
  // Stage new grants as conflicts for the shared promotion checks. Remove
  // only our own provisional rows on denial, leaving existing vetoes intact.
  await db.query(`INSERT INTO public.d4u_customer_identity(id,customer_no,email_normalized,status,source)
    SELECT r.key,r.cus,r.email,'conflict','flow' FROM jsonb_to_recordset($1) r(key text,cus text,email text)
    JOIN public.d4u_customer_profile p ON p.customer_no=r.cus
    WHERE p.source='legacy_flow_migration' AND p.status='active' ON CONFLICT DO NOTHING`,[JSON.stringify(unique)])
  const promoted=await promoteFlowOwners(db,unique,state)
  await db.query("DELETE FROM public.d4u_customer_identity WHERE id=ANY($1) AND status='conflict'",[unique.map(r=>r.key)])
  const winners=promoted.map(c=>c.cus)
  await refreshFlowAudit(db,winners)
  return winners
}
