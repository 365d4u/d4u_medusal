import { randomBytes, randomUUID } from 'node:crypto'
import { generateEntityId } from '@medusajs/framework/utils'
import type { FlowBatch } from '../../shared/contracts'
import type { Connection } from '../customization/store'
import { emailLocalPart } from './customer-name'
import { inspectFlowEmail } from './flow-customer-candidates'
import { reconcileFlowConflicts } from './flow-sync-conflicts'
import { blockedImportEmails } from './flow-customer-import'
import { insertSilentCustomers, lockAccountOwners, silentOwner, type SilentCustomer } from './silent-accounts'

export async function syncFlowCustomers(db:Connection, customers:FlowBatch['customers'],snapshot?:FlowBatch['conflict_snapshot']) {
  if (snapshot) {
    const {affected,preferred}=await reconcileFlowConflicts(db,snapshot)
    return refreshPrimary(db,affected,preferred)
  }
  if (!customers.length) return
  // Resolve ownership at source precision, including updates within one millisecond.
  // Older workers omit updated_at. Break ties by customer number, never page order.
  const {rows:owners}=await db.query<{pos:number,crm_id:string|null}>(`WITH latest AS (
      SELECT DISTINCT ON (customer_no) customer_no,crm_id,updated_at,pos
      FROM jsonb_to_recordset($1) AS c(customer_no text,crm_id text,updated_at timestamptz,pos int)
      ORDER BY customer_no,updated_at DESC NULLS LAST,pos DESC)
    SELECT pos,CASE WHEN row_number() OVER (
        PARTITION BY crm_id ORDER BY updated_at DESC NULLS LAST,customer_no COLLATE "C"
      )=1 THEN crm_id END AS crm_id
    FROM latest ORDER BY pos`,
    [JSON.stringify(customers.map(({customer_no,crm_id,updated_at},pos)=>({customer_no,crm_id,updated_at,pos})))])
  const profiles=owners.map(({pos,crm_id})=>{
    const c=customers[pos]
    const emails=[...new Set(c.emails.map(raw=>inspectFlowEmail(raw).email).filter((e):e is string=>!!e))]
    const status=c.merged_into_customer_no?'merged':c.is_deleted || c.deleted_at?'hold':'active'
    return {...c,crm_id,emails,status,display_name:emails.length?emailLocalPart(emails[0]):null}
  })
  // Release all old bindings before any insert. A previous owner can be in a
  // later page, or can itself be claiming another customer's ID in a swap.
  const unbound=profiles.filter(c=>c.crm_id===null).map(c=>c.customer_no)
  if (unbound.length) await db.query(`UPDATE public.d4u_customer_profile
    SET crm_id=NULL,updated_at=now(),version=version+1
    WHERE customer_no=ANY($1::text[]) AND crm_id IS NOT NULL`,[unbound])
  const bindings=profiles.filter(c=>c.crm_id!==null).map(({customer_no,crm_id})=>({customer_no,crm_id}))
  if (bindings.length) await db.query(`UPDATE public.d4u_customer_profile p
    SET crm_id=NULL,updated_at=now(),version=p.version+1
    FROM jsonb_to_recordset($1) AS target(customer_no text,crm_id text)
    WHERE p.crm_id=target.crm_id AND p.customer_no<>target.customer_no`,[JSON.stringify(bindings)])
  // A merge target can arrive in a later page. Hold it until its own snapshot arrives.
  await db.query(`INSERT INTO public.d4u_customer_profile(customer_no,source,status)
    SELECT DISTINCT n,'legacy_flow_migration','hold' FROM unnest($1::text[]) n WHERE n IS NOT NULL
    ON CONFLICT DO NOTHING`,[profiles.map(c=>c.merged_into_customer_no)])
  await db.query(`INSERT INTO public.d4u_customer_profile AS p
      (customer_no,source,status,merged_into_customer_no,display_name,crm_id,phone,contact_channel)
    SELECT customer_no,'legacy_flow_migration',status,merged_into_customer_no,display_name,crm_id,phone,contact_channel
    FROM jsonb_populate_recordset(NULL::public.d4u_customer_profile,$1)
    ON CONFLICT(customer_no) DO UPDATE SET status=excluded.status,merged_into_customer_no=excluded.merged_into_customer_no,
      display_name=excluded.display_name,crm_id=excluded.crm_id,phone=excluded.phone,contact_channel=excluded.contact_channel,
      updated_at=now(),version=p.version+1
    WHERE p.source='legacy_flow_migration' AND
      (p.status,p.merged_into_customer_no,p.display_name,p.crm_id,p.phone,p.contact_channel) IS DISTINCT FROM
      (excluded.status,excluded.merged_into_customer_no,excluded.display_name,excluded.crm_id,excluded.phone,excluded.contact_channel)`,
    [JSON.stringify(profiles)])

  const claims=profiles.flatMap(c=>c.status==='active'?c.emails.map(email_normalized=>({
    flow_cus_id:c.customer_no,email_normalized,conflict:c.conflict_emails.some(e=>e.toLowerCase()===email_normalized),
  })):[])
  const counts=new Map<string,number>()
  for (const {email_normalized:e} of claims) counts.set(e,(counts.get(e)??0)+1)
  const state=await lockAccountOwners(db,[...counts.keys()].sort(),[],true)
  // Retire only our own grants. Never reactivate an explicit operator revocation.
  await db.query(`UPDATE public.d4u_customer_identity i SET status='revoked',is_primary=false,updated_at=now()
    FROM jsonb_to_recordset($1) c(customer_no text,emails text[],status text)
    WHERE i.customer_no=c.customer_no AND i.source IN ('flow','flow_reconciled') AND i.verified_at IS NULL AND i.status='active'
      AND (c.status<>'active' OR NOT i.email_normalized=ANY(c.emails))`,[JSON.stringify(profiles)])
  const blocked=await blockedImportEmails(db,claims,state.owners)
  const create:SilentCustomer[]=[]
  for (const {email_normalized:email,flow_cus_id:cus,conflict} of claims) {
    if (conflict || (counts.get(email)??0)>1) {
      await db.query(`UPDATE public.d4u_customer_identity SET status='conflict',is_primary=false,updated_at=now()
        WHERE email_normalized=$1 AND source IN ('flow','flow_reconciled') AND verified_at IS NULL AND status='active'`,[email])
      continue
    }
    const owner=silentOwner(state,email)
    if (blocked.has(email) || owner.status!=='ok' || (owner.member?.prior_cus && owner.member.prior_cus!==cus)) continue
    const id=owner.member?.id??generateEntityId(undefined,'cus')
    const {rows}=await db.query(`INSERT INTO public.d4u_customer_identity AS i
        (id,customer_no,email_normalized,medusa_customer_id,source,snapshot_at,is_primary)
      SELECT $1,$2,$3,$4,'flow',now(),NOT EXISTS(SELECT 1 FROM public.d4u_customer_identity
        WHERE customer_no=$2 AND is_primary AND status='active')
      ON CONFLICT(customer_no,email_normalized) DO UPDATE SET medusa_customer_id=excluded.medusa_customer_id,updated_at=now()
        WHERE i.source='flow' AND i.status='active' AND i.verified_at IS NULL AND i.medusa_customer_id IS NULL
      RETURNING id`,['CID_'+randomBytes(16).toString('hex').toUpperCase(),cus,email,id])
    if (rows.length && !owner.member) create.push({id,email,cus})
  }
  await insertSilentCustomers(db,create,randomUUID(),'flow-sync-v1')
  await refreshPrimary(db,profiles.map(p=>p.customer_no))
}

async function refreshPrimary(db:Connection,numbers:string[],preferred:string[]=[]) {
  // If the previous primary disappeared, promote only a Flow-owned, unverified row.
  await db.query(`WITH candidates AS (
      SELECT DISTINCT ON (i.customer_no) i.id FROM public.d4u_customer_identity i
      WHERE i.customer_no=ANY($1) AND i.status='active' AND i.source IN ('flow','flow_reconciled') AND i.verified_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity live
          WHERE live.customer_no=i.customer_no AND live.status='active' AND live.is_primary)
      ORDER BY i.customer_no,(i.medusa_customer_id=ANY($2)) DESC NULLS LAST,i.created_at,i.id)
    UPDATE public.d4u_customer_identity SET is_primary=true,updated_at=now() WHERE id IN (SELECT id FROM candidates)`,
    [numbers,preferred])
  // Release stale primary pointers only when they belonged to a retired Flow identity.
  await db.query(`WITH choice AS (
      SELECT p.customer_no,(SELECT i.medusa_customer_id FROM public.d4u_customer_identity i
        WHERE i.customer_no=p.customer_no AND i.status='active' AND i.medusa_customer_id IS NOT NULL
        ORDER BY i.is_primary DESC,i.created_at,i.id LIMIT 1) AS owner
      FROM public.d4u_customer_profile p WHERE p.customer_no=ANY($1) AND p.source='legacy_flow_migration'
        AND (p.primary_medusa_customer_id IS NULL OR EXISTS (SELECT 1 FROM public.d4u_customer_identity old
          WHERE old.customer_no=p.customer_no AND old.source IN ('flow','flow_reconciled','legacy_flow_migration')
            AND old.verified_at IS NULL AND old.status<>'active'
            AND old.medusa_customer_id=p.primary_medusa_customer_id)))
    UPDATE public.d4u_customer_profile p SET primary_medusa_customer_id=c.owner,updated_at=now(),version=version+1
    FROM choice c WHERE p.customer_no=c.customer_no AND p.primary_medusa_customer_id IS DISTINCT FROM c.owner`,
    [numbers])
}
