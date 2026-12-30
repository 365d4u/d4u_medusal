import { randomBytes } from 'node:crypto'
import type { Connection } from '../customization/store'
import { historicalMailboxCollision } from './customer-root'
import { inspectFlowEmail } from './flow-customer-candidates'
import { lockAccountOwners,lockNativeOwners,silentOwner } from './silent-accounts'

export type MirrorClaim={flow_cus_id:string,email_normalized:string}
type Candidate=MirrorClaim & {
  id:string,prior:string,crm_id:string|null,is_primary:boolean,
  staging:boolean,mirror:boolean,metadata:boolean
}
const reasons=['metadata','staging','mirror'] as const

// A promotion can also transfer a retired shell before the regular delta
// pass. Both paths must preserve a competing CRM binding as a veto.
export const compatibleFlowCrm=`(p.crm_id IS NULL OR (p.crm_id<>'' AND p.crm_id=btrim(p.crm_id)))
    AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_profile other
      WHERE other.customer_no<>p.customer_no AND other.crm_id=p.crm_id)
    AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_staging rival
      WHERE rival.crm_id=p.crm_id AND rival.flow_cus_id<>p.customer_no)
    AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_staging own
      WHERE own.flow_cus_id=p.customer_no AND (own.merged_into_cus_id IS NOT NULL
        OR (own.crm_id IS NOT NULL AND own.crm_id IS DISTINCT FROM p.crm_id)))
    AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email other
      WHERE other.email_status<>'revoked' AND other.flow_cus_id<>p.customer_no AND other.crm_id=p.crm_id)`

export const mirrorDrift=`(c.metadata->>'flow_cus_id'<>p.customer_no OR s.flow_cus_id IS NULL OR s.crm_id IS DISTINCT FROM p.crm_id
    OR e.id IS NULL OR e.linked_customer_id IS DISTINCT FROM c.id OR e.crm_id IS DISTINCT FROM p.crm_id)`

// The active identity must already link the exact account. A delta is never
// evidence to move an identity, reactivate a veto or transfer a CRM key.
const candidates=`WITH RECURSIVE claims AS (
    SELECT DISTINCT * FROM jsonb_to_recordset($1) c(flow_cus_id text,email_normalized text)
  ), family AS (
    SELECT DISTINCT flow_cus_id root,flow_cus_id member FROM claims
    UNION
    SELECT f.root,p.customer_no FROM family f JOIN public.d4u_customer_profile p ON p.merged_into_customer_no=f.member
  )
  SELECT b.*,c.id,c.metadata->>'flow_cus_id' prior,p.crm_id,i.is_primary,
    c.metadata->>'flow_cus_id'<>p.customer_no metadata,
    s.flow_cus_id IS NULL OR s.crm_id IS DISTINCT FROM p.crm_id staging,
    e.id IS NULL OR e.linked_customer_id IS DISTINCT FROM c.id OR e.crm_id IS DISTINCT FROM p.crm_id mirror
  FROM claims b JOIN public.d4u_customer_profile p ON p.customer_no=b.flow_cus_id
  JOIN public.d4u_customer_identity i ON i.customer_no=p.customer_no AND i.email_normalized=b.email_normalized
  JOIN public.customer c ON c.id=i.medusa_customer_id
  LEFT JOIN public.d4u_flow_customer_staging s ON s.flow_cus_id=p.customer_no
  LEFT JOIN public.d4u_flow_customer_email e ON e.flow_cus_id=p.customer_no AND e.email_normalized=i.email_normalized
  WHERE p.status='active' AND p.source='legacy_flow_migration' AND p.audit_status IN ('ok','clean','no_email')
    AND p.customer_no ~ '^CUS[0-9]+$' AND i.status='active' AND i.source IN ('flow','flow_reconciled','legacy_flow_migration')
    AND ${compatibleFlowCrm}
    AND c.deleted_at IS NULL AND c.has_account AND c.metadata->>'source'='flow_import'
    AND ${mirrorDrift}
    AND (c.metadata->>'flow_cus_id'=p.customer_no OR EXISTS (
      SELECT 1 FROM public.d4u_customer_identity old JOIN public.d4u_customer_profile src USING(customer_no)
      WHERE old.customer_no=c.metadata->>'flow_cus_id' AND old.email_normalized=i.email_normalized
        AND old.status='revoked' AND (old.medusa_customer_id IS NULL OR old.medusa_customer_id=c.id)
        AND src.source='legacy_flow_migration' AND old.source IN ('flow','flow_reconciled','legacy_flow_migration','flow_shell_retired')
        AND (src.status<>'merged' OR EXISTS (SELECT 1 FROM family f WHERE f.root=p.customer_no AND f.member=src.customer_no))
        AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email m WHERE m.id=old.source_id AND m.source='admin_manual')))
    AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity other
      WHERE other.id<>i.id AND (other.email_normalized=i.email_normalized OR other.medusa_customer_id=c.id)
        AND (other.status<>'revoked' OR other.email_normalized<>i.email_normalized))
    AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_profile other
      WHERE other.customer_no<>p.customer_no AND other.primary_medusa_customer_id=c.id)
    AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_order_staging s
      WHERE s.flow_email_normalized=i.email_normalized AND s.audit_bucket='C1_MULTI_CUS'
        AND NOT (i.source='flow_reconciled' AND i.snapshot_at IS NOT NULL
          AND i.snapshot_at>s.updated_at AND ${historicalMailboxCollision}))
    AND NOT EXISTS (SELECT 1 FROM family f JOIN public.d4u_customer_profile child ON child.customer_no=f.member
      LEFT JOIN public.d4u_flow_customer_staging m ON m.flow_cus_id=f.member
      WHERE f.root=p.customer_no AND (child.source<>'legacy_flow_migration' OR child.audit_status='conflict_multi_cus'
        OR (child.crm_id IS NOT NULL AND child.crm_id IS DISTINCT FROM p.crm_id)
        OR (m.crm_id IS NOT NULL AND m.crm_id IS DISTINCT FROM p.crm_id)
        OR m.audit_status NOT IN ('ok','no_email') OR m.email_count>5
        -- The recursive join proves the merge path to this root. The global
        -- identity check above excludes every competing non-revoked grant.
        OR EXISTS (SELECT 1 FROM public.d4u_flow_customer_email denied
          WHERE denied.flow_cus_id=f.member AND denied.email_normalized=i.email_normalized AND denied.email_status='revoked'
            AND (f.member=p.customer_no OR child.status<>'merged' OR child.merged_into_customer_no IS NULL
              OR child.audit_status NOT IN ('ok','clean','no_email') OR denied.source<>'flow_sync'
              OR (denied.linked_customer_id IS NOT NULL AND denied.linked_customer_id<>c.id)))
        OR EXISTS (SELECT 1 FROM public.d4u_customer_identity veto
          WHERE veto.customer_no=f.member AND veto.status IN ('conflict','hold','pending'))))
    AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity live
      WHERE live.customer_no=p.customer_no AND live.status='active' OFFSET 5)
    AND (e.id IS NULL OR (e.source='flow_sync' AND e.email_status='active'
      AND (e.linked_customer_id IS NULL OR e.linked_customer_id=c.id)
      AND (e.crm_id IS NULL OR e.crm_id=p.crm_id)))
    AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email other
      WHERE other.id=i.source_id AND other.source='admin_manual')
    AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email other
      WHERE other.linked_customer_id=c.id AND other.email_normalized<>i.email_normalized)
    AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email other
      WHERE other.email_status<>'revoked' AND other.flow_cus_id<>p.customer_no AND other.email_normalized=i.email_normalized)
    AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email other
      WHERE other.flow_cus_id=p.customer_no AND other.email_status<>'revoked'
        AND (other.email_status<>'active' OR (other.crm_id IS NOT NULL AND other.crm_id IS DISTINCT FROM p.crm_id)))
  ORDER BY p.customer_no,i.id`

// Call inside the Flow transaction, after all identity decisions and primary
// selection. Re-read native owners so newly created accounts and guests count.
export async function syncFlowAccountMirrors(db:Connection,claims:MirrorClaim[],apply=true) {
  if (!claims.length) return []
  const emails=[...new Set(claims.map(c=>c.email_normalized))].sort()
  const state=await lockAccountOwners(db,emails,[],apply)
  if (apply) await lockNativeOwners(db,state.owners.map(o=>o.id))
  const {rows}=await db.query<Candidate>(candidates+(apply?' FOR UPDATE OF p,i':''),[JSON.stringify(claims)])
  const changes=rows.filter(r=>{
    const owner=silentOwner(state,r.email_normalized)
    return owner.status==='ok' && owner.member?.id===r.id && inspectFlowEmail(r.email_normalized).email===r.email_normalized
  })
  if (apply && changes.length) await writeMirrors(db,changes)
  return changes.map(r=>({customer_no:r.flow_cus_id,reasons:reasons.filter(key=>r[key])}))
}

async function writeMirrors(db:Connection,changes:Candidate[]) {
  const data=[JSON.stringify(changes.map(r=>({...r,key:'FCE_'+randomBytes(16).toString('hex').toUpperCase()})))]
  const input=`jsonb_to_recordset($1) r(flow_cus_id text,email_normalized text,id text,prior text,crm_id text,
    key text,is_primary boolean,staging boolean,mirror boolean,metadata boolean)`
  const staged=await db.query(`INSERT INTO public.d4u_flow_customer_staging AS s(flow_cus_id,crm_id,email_count)
    SELECT DISTINCT r.flow_cus_id,r.crm_id,(SELECT count(*) FROM public.d4u_customer_identity i
      WHERE i.customer_no=r.flow_cus_id AND i.status='active') FROM ${input} WHERE r.staging
    ON CONFLICT(flow_cus_id) DO UPDATE SET crm_id=excluded.crm_id,last_synced_at=now(),updated_at=now()
      WHERE s.crm_id IS NULL AND s.merged_into_cus_id IS NULL AND s.audit_status IN ('ok','no_email')
    RETURNING flow_cus_id`,data)
  const mirrored=await db.query(`INSERT INTO public.d4u_flow_customer_email AS e
      (id,flow_cus_id,email_normalized,linked_customer_id,crm_id,is_primary)
    SELECT r.key,r.flow_cus_id,r.email_normalized,r.id,r.crm_id,r.is_primary FROM ${input} WHERE r.mirror
    ON CONFLICT(flow_cus_id,email_normalized) DO UPDATE SET linked_customer_id=excluded.linked_customer_id,
      crm_id=excluded.crm_id,snapshot_at=now(),updated_at=now()
      WHERE e.source='flow_sync' AND e.email_status='active'
        AND (e.linked_customer_id IS NULL OR e.linked_customer_id=excluded.linked_customer_id)
        AND (e.crm_id IS NULL OR e.crm_id=excluded.crm_id)
    RETURNING id`,data)
  const moved=await db.query(`UPDATE public.customer c SET updated_at=now(),
      metadata=jsonb_set(c.metadata,'{flow_cus_id}',to_jsonb(r.flow_cus_id))
    FROM ${input} WHERE r.metadata AND c.id=r.id AND c.metadata->>'source'='flow_import'
      AND c.metadata->>'flow_cus_id'=r.prior AND c.has_account AND c.deleted_at IS NULL RETURNING c.id`,data)
  if (staged.rows.length!==new Set(changes.filter(r=>r.staging).map(r=>r.flow_cus_id)).size ||
      mirrored.rows.length!==changes.filter(r=>r.mirror).length || moved.rows.length!==changes.filter(r=>r.metadata).length)
    throw new Error('Incomplete Flow account mirror repair')
}
