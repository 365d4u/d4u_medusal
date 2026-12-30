import type { Connection } from '../customization/store'
import { mailboxWhitespace } from './flow-customer-candidates'
import type { SilentCustomer } from './silent-accounts'

type Candidate=SilentCustomer & {member?:string,prior?:string|null}
export type Promotion=SilentCustomer & {member:string|null,release:string|null}

// The caller supplies r(prior,email,id) and the (possibly absent)
// native customer c. Even an unlinked identity must pass mailbox and CUS checks.
export const silentShell=`(r.id IS NULL OR (c.deleted_at IS NULL AND c.has_account AND lower(btrim(c.email,$2))=r.email
      AND c.metadata->>'source'='flow_import' AND c.metadata->>'flow_cus_id'=r.prior
      AND c.metadata->>'rule_version' IN ('flow-sync-v1','flow-single-email-v1','flow-multi-email-v1','customer-master-v1')
      AND nullif(btrim(c.metadata->>'batch_id'),'') IS NOT NULL
      AND nullif(btrim(c.metadata->>'imported_at'),'') IS NOT NULL))
      AND NOT EXISTS (SELECT 1 FROM public.d4u_order o WHERE o.customer_no=r.prior
        AND o.deleted_at IS NULL AND lower(btrim(o.status)) NOT IN ('cancelled','canceled'))
      AND NOT EXISTS (SELECT 1 FROM public.d4u_order o WHERE o.customer_no IS NULL
        AND o.deleted_at IS NULL AND lower(btrim(o.status)) NOT IN ('cancelled','canceled')
        AND o.detail_json->>'flow_customer_no'=r.prior)
      AND NOT EXISTS (SELECT 1 FROM public."order" n WHERE n.customer_id=c.id)
      AND NOT EXISTS (SELECT 1 FROM public.auth_identity a WHERE a.app_metadata->>'customer_id'=c.id)
      AND NOT EXISTS (SELECT 1 FROM public.provider_identity a WHERE lower(btrim(a.entity_id,$2))=r.email)
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_auth_identity a
        WHERE a.customer_id=c.id OR a.email_normalized=r.email)
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_credential_state a WHERE a.customer_id=c.id)
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_refresh_session a WHERE a.customer_id=c.id)
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_auth_otp a
        WHERE a.email_normalized=r.email AND a.consumed_at IS NOT NULL)`

// insertSilentCustomers creates only a customer. Its metadata survives a later
// login, so require both provenance and absence of account activity. Even a
// provider-less Medusa auth_identity can be the durable record of OTP login.
export async function transferableShells(db:Connection,candidates:Candidate[]) {
  const foreign=candidates.filter(c=>c.member && c.prior && c.prior!==c.cus)
  if (!foreign.length) return new Set<string>()
  const {rows}=await db.query<{email:string}>(`SELECT r.email
    FROM jsonb_to_recordset($1) r(email text,cus text,id text,prior text)
    JOIN public.customer c ON c.id=r.id
    JOIN public.d4u_customer_identity old ON old.customer_no=r.prior AND old.email_normalized=r.email
    JOIN public.d4u_customer_profile p ON p.customer_no=old.customer_no
    WHERE old.status='revoked' AND old.medusa_customer_id=c.id AND old.verified_at IS NULL
      AND old.source IN ('flow','legacy_flow_migration','flow_reconciled','flow_shell_retired')
      AND p.source='legacy_flow_migration' AND (p.status='active' OR
        (old.source='flow_shell_retired' AND (p.status='hold' OR p.merged_into_customer_no=r.cus)))
      AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email e
        WHERE e.id=old.source_id AND e.source='admin_manual')
      AND ${silentShell}`,[JSON.stringify(foreign),mailboxWhitespace])
  return new Set(rows.map(r=>r.email))
}

// Only a successful promotion can release its matching shell. Clear the old
// primary before refreshPrimary claims the partial unique index for the winner.
export async function transferShells(db:Connection,promoted:Promotion[]) {
  const transfers=promoted.filter(c=>c.release)
  if (!transfers.length) return
  const data=[JSON.stringify(transfers)]
  const records='jsonb_to_recordset($1) r(email text,cus text,id text,release text)'
  const released=await db.query(`UPDATE public.d4u_customer_identity i
    SET medusa_customer_id=NULL,is_primary=false,updated_at=now() FROM ${records}
    WHERE i.customer_no=r.release AND i.email_normalized=r.email AND i.status='revoked'
      AND i.medusa_customer_id=r.id RETURNING i.id`,data)
  await db.query(`UPDATE public.d4u_customer_profile p SET primary_medusa_customer_id=NULL,
      version=p.version+1,updated_at=now() FROM ${records}
    WHERE p.customer_no=r.release AND p.primary_medusa_customer_id=r.id`,data)
  await db.query(`UPDATE public.d4u_flow_customer_email e SET linked_customer_id=NULL,updated_at=now()
    FROM ${records} WHERE e.flow_cus_id=r.release AND e.email_normalized=r.email
      AND e.source='flow_sync' AND e.email_status='revoked' AND e.linked_customer_id=r.id`,data)
  const moved=await db.query(`UPDATE public.customer c SET updated_at=now(),
      metadata=jsonb_set(c.metadata,'{flow_cus_id}',to_jsonb(r.cus))
    FROM ${records} WHERE c.id=r.id AND c.metadata->>'flow_cus_id'=r.release RETURNING c.id`,data)
  if (released.rows.length!==transfers.length || moved.rows.length!==transfers.length)
    throw new Error('Incomplete Flow shell transfer')
}
