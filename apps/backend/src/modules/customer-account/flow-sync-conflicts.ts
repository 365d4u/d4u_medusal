import { randomBytes,randomUUID } from 'node:crypto'
import { generateEntityId } from '@medusajs/framework/utils'
import type { FlowBatch } from '../../shared/contracts'
import type { Connection } from '../customization/store'
import { historicalMailboxCollision } from './customer-root'
import { inspectFlowEmail } from './flow-customer-candidates'
import { compatibleFlowCrm } from './flow-account-mirror'
import { transferableShells,transferShells,type Promotion } from './flow-sync-shells'
import { insertSilentCustomers,lockAccountOwners,lockNativeOwners,silentOwner } from './silent-accounts'

type Snapshot=NonNullable<FlowBatch['conflict_snapshot']>
const directory='jsonb_to_recordset($1) d(email text,customer_nos text[])'
// Backfill copied both automated and manual mirror records under the same source.
const automatic=`EXISTS (SELECT 1 FROM public.d4u_customer_profile own
    WHERE own.customer_no=i.customer_no AND own.source='legacy_flow_migration')
  AND i.source IN ('flow','legacy_flow_migration','flow_reconciled') AND i.verified_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email manual
    WHERE manual.id=i.source_id AND manual.source='admin_manual')`

// Run in the same serialized transaction as the watermark check. Only a complete
// mailbox snapshot can retire conflicts. Never infer ownership from a delta page.
export async function reconcileFlowConflicts(db:Connection,snapshot:Snapshot) {
  const conflicts=new Set(snapshot.conflict_emails)
  const owners=snapshot.owners.filter(o=>inspectFlowEmail(o.email).email===o.email)
  const emails=owners.map(o=>o.email).sort()
  const data=JSON.stringify(owners)
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('d4u-flow:customer-mirror',0))")
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('d4u:customer-backfill',0))")
  const state=await lockAccountOwners(db,emails,[],true)
  await lockNativeOwners(db,state.owners.map(o=>o.id))
  // Match the profile-before-identity lock order of staff edits and merges.
  const {rows:profiles}=await db.query<{customer_no:string}>(`SELECT customer_no FROM public.d4u_customer_profile
    WHERE customer_no=ANY($1) OR customer_no IN (
      SELECT customer_no FROM public.d4u_customer_identity WHERE email_normalized=ANY($2))
    ORDER BY customer_no FOR UPDATE`,[owners.flatMap(o=>o.customer_nos),emails])
  const affected=profiles.map(p=>p.customer_no)
  const {rows:existing}=await db.query<{email_normalized:string,status:string,source:string}>(`SELECT email_normalized,status,source
    FROM public.d4u_customer_identity WHERE email_normalized=ANY($1)
    ORDER BY customer_no,id FOR UPDATE`,[emails])
  const pending=new Set(existing.filter(i=>i.status==='conflict').map(i=>i.email_normalized))

  const active=new Set(existing.filter(i=>i.status==='active').map(i=>i.email_normalized))
  for (const i of existing) if (i.status==='revoked' && i.source==='flow_shell_retired' && !active.has(i.email_normalized))
    pending.add(i.email_normalized)

  // Record both sides of new collisions. A missing survivor stays in the retry
  // inventory if account ownership cannot be established on this run.
  const claims=owners.flatMap(({email,customer_nos})=>conflicts.has(email) || pending.has(email)
    ?customer_nos.map(customer_no=>({id:'CID_'+randomBytes(16).toString('hex').toUpperCase(),customer_no,email})) :[])
  await db.query(`INSERT INTO public.d4u_customer_identity(id,customer_no,email_normalized,status,source,snapshot_at)
    SELECT c.id,c.customer_no,c.email,'conflict','flow',now()
    FROM jsonb_to_recordset($1) c(id text,customer_no text,email text)
    JOIN public.d4u_customer_profile p USING(customer_no)
    WHERE p.status='active' AND p.source='legacy_flow_migration'
    ON CONFLICT(customer_no,email_normalized) DO NOTHING`,[JSON.stringify(claims)])
  await db.query(`UPDATE public.d4u_customer_identity i SET status='conflict',is_primary=false,updated_at=now()
    FROM ${directory} WHERE i.email_normalized=d.email AND cardinality(d.customer_nos)>1
      AND i.customer_no=ANY(d.customer_nos) AND i.status='active' AND ${automatic}
      AND EXISTS (SELECT 1 FROM public.d4u_customer_profile p WHERE p.customer_no=i.customer_no AND p.status='active')`,[data])
  // The storefront also checks the legacy mirror. Only retire the exact
  // automatic mirror of a losing conflict. Never release a verified address.
  await db.query(`UPDATE public.d4u_customer_identity i SET status='revoked',is_primary=false,updated_at=now()
    FROM ${directory} WHERE i.email_normalized=d.email AND NOT i.customer_no=ANY(d.customer_nos)
      AND i.status='conflict' AND ${automatic}`,[data])
  // A delta or a previous snapshot may already have retired the identity.
  await db.query(`UPDATE public.d4u_flow_customer_email e SET email_status='revoked',is_primary=false,snapshot_at=now(),updated_at=now()
    FROM public.d4u_customer_identity i JOIN ${directory} ON i.email_normalized=d.email
    WHERE i.status='revoked' AND NOT i.customer_no=ANY(d.customer_nos) AND ${automatic}
      AND e.email_normalized=i.email_normalized AND e.flow_cus_id=i.customer_no
      AND (e.linked_customer_id IS NULL OR e.linked_customer_id=i.medusa_customer_id)
      AND e.source='flow_sync' AND e.email_status IN ('active','conflict_multi_cus')`,[data])

  const unique=owners.flatMap(({email,customer_nos})=>
    pending.has(email) && !conflicts.has(email) && customer_nos.length===1?[{email,cus:customer_nos[0]}]:[])
  const promoted=await promoteFlowOwners(db,unique,state,snapshot.snapshot_at)
  await refreshFlowAudit(db,affected)
  return {affected,preferred:promoted.map(c=>c.id)}
}

// Both paths enforce the same negative decisions. Only a complete directory
// snapshot can supersede an old staging collision.
export async function promoteFlowOwners(db:Connection,unique:{email:string,cus:string}[],
  state:Awaited<ReturnType<typeof lockAccountOwners>>,snapshotAt?:string) {
  const candidates=unique.flatMap(({email,cus})=>{
    const owner=silentOwner(state,email)
    if (owner.status!=='ok') return []
    return [{email,cus,member:owner.member?.id,prior:owner.member?.prior_cus,id:owner.member?.id??generateEntityId(undefined,'cus')}]
  })
  const shells=await transferableShells(db,candidates)
  const grants=candidates.map(c=>({...c,release:shells.has(c.email)?c.prior:null}))
  // Every retired account must already belong to the winner or be the one
  // proven shell. A null ID reserves nothing, regardless of the peer's orders.
  const {rows:promoted}=await db.query<Promotion>(`
    UPDATE public.d4u_customer_identity i SET status='active',is_primary=false,medusa_customer_id=c.id,
      source='flow_reconciled',
      snapshot_at=least($2::timestamptz,now()),updated_at=now()
    FROM jsonb_to_recordset($1) c(email text,cus text,id text,member text,prior text,release text)
    JOIN public.d4u_customer_profile p ON p.customer_no=c.cus
    WHERE i.email_normalized=c.email AND i.customer_no=c.cus AND i.status='conflict'
      AND p.status='active' AND p.source='legacy_flow_migration' AND ${automatic}
      AND p.audit_status IN ('ok','clean','no_email','conflict_multi_cus')
      AND ${compatibleFlowCrm}
      AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_staging s
        WHERE s.flow_cus_id=c.cus AND s.audit_status NOT IN ('ok','no_email','conflict_multi_cus'))
      AND (i.medusa_customer_id IS NULL OR i.medusa_customer_id=c.member)
      AND (c.release IS NOT NULL OR c.prior IS NULL OR c.prior=c.cus)
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity retired
        JOIN public.d4u_customer_profile src USING(customer_no)
        WHERE retired.email_normalized=c.email AND retired.source='flow_shell_retired'
          AND ((src.status='merged' AND src.merged_into_customer_no<>c.cus)
            OR (retired.medusa_customer_id IS NOT NULL AND retired.customer_no IS DISTINCT FROM c.release)))
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity other WHERE other.id<>i.id
        AND ((other.email_normalized=c.email AND (other.status<>'revoked'
            OR (other.medusa_customer_id IS NOT NULL AND other.medusa_customer_id IS DISTINCT FROM i.medusa_customer_id
              AND other.customer_no IS DISTINCT FROM c.release)))
          OR (other.medusa_customer_id=c.id AND other.email_normalized<>c.email)))
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_profile other
        WHERE other.primary_medusa_customer_id=c.id AND other.status='active' AND other.customer_no<>c.cus
          AND other.customer_no IS DISTINCT FROM c.release)
      AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email e
        LEFT JOIN public.d4u_flow_customer_staging s ON s.flow_cus_id=e.flow_cus_id
        WHERE (e.linked_customer_id=c.id AND e.email_normalized<>c.email)
          OR (e.email_normalized=c.email AND (e.email_status<>'revoked' OR e.flow_cus_id=c.cus)
            AND (e.flow_cus_id<>c.cus OR e.email_status NOT IN ('active','conflict_multi_cus')
              OR e.source<>'flow_sync' OR (e.crm_id IS NOT NULL AND e.crm_id IS DISTINCT FROM s.crm_id)
              OR (e.linked_customer_id IS NOT NULL AND e.linked_customer_id IS DISTINCT FROM c.member))))
      AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_order_staging s
        WHERE s.flow_email_normalized=c.email AND s.audit_bucket='C1_MULTI_CUS'
          AND NOT ($2::timestamptz IS NOT NULL AND s.updated_at<least($2::timestamptz,now()) AND ${historicalMailboxCollision}))
    RETURNING c.email,c.cus,c.id,c.member,c.release`,[JSON.stringify(grants),snapshotAt??null])
  await transferShells(db,promoted)
  await insertSilentCustomers(db,promoted.filter(c=>!c.member),randomUUID(),'flow-sync-v1')
  await db.query(`UPDATE public.d4u_flow_customer_email e SET email_status='active',linked_customer_id=c.id,snapshot_at=now(),updated_at=now()
    FROM jsonb_to_recordset($1) c(email text,cus text,id text)
    WHERE e.email_normalized=c.email AND e.flow_cus_id=c.cus AND e.source='flow_sync'
      AND e.email_status='conflict_multi_cus'`,[JSON.stringify(promoted)])
  // A revoked family mirror vetoes storefront access unless the winner
  // has a live mirror too. Some incremental profiles have no staging row.
  const retired=await db.query<Pick<Promotion,'email'|'cus'|'id'>>(`SELECT c.* FROM jsonb_to_recordset($1) c(email text,cus text,id text)
    WHERE EXISTS (SELECT 1 FROM public.d4u_customer_identity old WHERE old.email_normalized=c.email
      AND old.status='revoked' AND old.source='flow_shell_retired')`,[JSON.stringify(promoted)])
  if (retired.rows.length) {
    await db.query(`INSERT INTO public.d4u_flow_customer_staging AS s(flow_cus_id,crm_id)
      SELECT customer_no,crm_id FROM public.d4u_customer_profile WHERE customer_no=ANY($1)
      ON CONFLICT(flow_cus_id) DO UPDATE SET crm_id=excluded.crm_id,last_synced_at=now(),updated_at=now()
        WHERE s.crm_id IS NULL AND excluded.crm_id IS NOT NULL`,[retired.rows.map(r=>r.cus)])
    await db.query(`INSERT INTO public.d4u_flow_customer_email AS e(id,flow_cus_id,email_normalized,linked_customer_id,crm_id)
      SELECT c.key,c.cus,c.email,c.id,s.crm_id FROM jsonb_to_recordset($1) c(email text,cus text,id text,key text)
      JOIN public.d4u_flow_customer_staging s ON s.flow_cus_id=c.cus
      ON CONFLICT(flow_cus_id,email_normalized) DO UPDATE SET linked_customer_id=excluded.linked_customer_id,
        crm_id=excluded.crm_id,updated_at=now() WHERE e.source='flow_sync' AND e.email_status='active'
          AND (e.linked_customer_id IS NULL OR (e.crm_id IS NULL AND excluded.crm_id IS NOT NULL))`,
      [JSON.stringify(retired.rows.map(r=>({...r,key:'FCE_'+randomBytes(16).toString('hex').toUpperCase()})))])
  }
  return promoted
}

export async function refreshFlowAudit(db:Connection,affected:string[]) {
  await db.query(`WITH decisions AS (
      SELECT p.customer_no,CASE WHEN bool_or(i.status='conflict') THEN 'conflict_multi_cus'
        WHEN bool_or(i.status='active') THEN 'ok' ELSE 'no_email' END AS audit
      FROM public.d4u_customer_profile p JOIN public.d4u_customer_identity i USING(customer_no)
      WHERE p.customer_no=ANY($1) AND p.status='active' AND p.source='legacy_flow_migration'
        AND p.audit_status IN ('ok','no_email','conflict_multi_cus')
      GROUP BY p.customer_no
    )
    UPDATE public.d4u_customer_profile p SET audit_status=d.audit,version=p.version+1,updated_at=now()
    FROM decisions d WHERE p.customer_no=d.customer_no AND p.audit_status<>d.audit`,[affected])
  await db.query(`UPDATE public.d4u_flow_customer_staging s SET
      audit_status=CASE WHEN p.audit_status='clean' THEN 'ok' ELSE p.audit_status END,updated_at=now()
    FROM public.d4u_customer_profile p WHERE s.flow_cus_id=p.customer_no AND p.customer_no=ANY($1)
      AND p.status='active' AND s.audit_status='conflict_multi_cus' AND p.audit_status IN ('ok','clean','no_email')
      AND p.source='legacy_flow_migration'
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity i
        WHERE i.customer_no=p.customer_no AND i.status IN ('conflict','hold'))
      AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email e
        WHERE e.flow_cus_id=s.flow_cus_id AND e.email_status IN ('conflict_multi_cus','hold_overflow'))`,[affected])
}
