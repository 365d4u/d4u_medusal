import { randomBytes, randomUUID } from 'node:crypto'
import { generateEntityId } from '@medusajs/framework/utils'
import type { FlowBatch } from '../../shared/contracts'
import type { Connection } from '../customization/store'
import { attachFlowOrders } from './flow-order-owners'
import { blockedFlowProfiles } from './flow-profile-guard'
import { resolveOrderRoot } from './customer-root'
import { nativeWebsiteOrder } from './native-order-owner'
import { emailLocalPart } from './customer-name'
import { inspectFlowEmail } from './flow-customer-candidates'
import { reconcileFlowConflicts } from './flow-sync-conflicts'
import { blockedImportEmails } from './flow-customer-import'
import { insertSilentCustomers, silentOwner, type SilentCustomer } from './silent-accounts'
import { lockFlowAccounts, retireFlowShells } from './flow-sync-retirement'
import { syncFlowAccountMirrors } from './flow-account-mirror'

export async function syncFlowCustomers(db:Connection, customers:FlowBatch['customers'],snapshot?:FlowBatch['conflict_snapshot'],ordered:string[]=[]) {
  if (!snapshot && !customers.length) return
  const blocked=await blockedFlowProfiles(db,[
    ...customers.map(c=>c.customer_no),
    ...customers.flatMap(c=>c.merged_into_customer_no?[c.merged_into_customer_no]:[]),
    ...(snapshot?.owners.flatMap(o=>o.customer_nos)??[]),
  ],customers.flatMap(c=>c.crm_id?[c.crm_id]:[]))
  if (snapshot) {
    // Never turn an ambiguous snapshot into a single-owner grant by dropping a peer.
    snapshot={...snapshot,owners:snapshot.owners.filter(o=>!o.customer_nos.some(n=>blocked.numbers.has(n)))}
    const {affected,preferred}=await reconcileFlowConflicts(db,snapshot)
    await refreshPrimary(db,affected,preferred)
    await syncFlowAccountMirrors(db,snapshot.owners.flatMap(({email,customer_nos})=>
      customer_nos.length===1 && inspectFlowEmail(email).email===email
        ? [{flow_cus_id:customer_nos[0],email_normalized:email}] : []))
    await attachFlowOrders(db,affected)
    return attachWebsiteOrders(db,preferred)
  }
  customers=customers.filter(c=>!blocked.numbers.has(c.customer_no) &&
    !(c.merged_into_customer_no && blocked.numbers.has(c.merged_into_customer_no)) &&
    !(c.crm_id && blocked.crmIds.has(c.crm_id)))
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
  const retiring=profiles.filter(p=>p.status!=='active').map(p=>p.customer_no)
  const active=profiles.filter(p=>p.status==='active').map(p=>p.customer_no)
  const state=await lockFlowAccounts(db,retiring,profiles.flatMap(p=>p.emails),true,active)
  // Release all old bindings before any insert. A previous owner can be in a
  // later page, or can itself be claiming another customer's ID in a swap.
  const unbound=profiles.filter(c=>c.crm_id===null).map(c=>c.customer_no)
  if (unbound.length) await db.query(`UPDATE public.d4u_customer_profile
    SET crm_id=NULL,updated_at=now(),version=version+1
    WHERE source='legacy_flow_migration' AND customer_no=ANY($1::text[]) AND crm_id IS NOT NULL`,[unbound])
  const bindings=profiles.filter(c=>c.crm_id!==null).map(({customer_no,crm_id})=>({customer_no,crm_id}))
  // Merged rows do not occupy the partial unique index. Preserve their
  // lineage evidence until their own delta arrives.
  if (bindings.length) await db.query(`UPDATE public.d4u_customer_profile p
    SET crm_id=NULL,updated_at=now(),version=p.version+1
    FROM jsonb_to_recordset($1) AS target(customer_no text,crm_id text)
    WHERE p.source='legacy_flow_migration' AND p.status<>'merged'
      AND p.crm_id=target.crm_id AND p.customer_no<>target.customer_no`,[JSON.stringify(bindings)])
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

  // A merge can span pages. Only accept a live Flow root, and count a
  // mailbox repeated on the same family once, preserving any conflict veto.
  const grants=new Map<string,{flow_cus_id:string,email_normalized:string,conflict:boolean}>()
  for (const profile of profiles) {
    if (!profile.emails.length || profile.is_deleted || profile.deleted_at) continue
    const no=profile.status==='merged' ?
      (await resolveOrderRoot(db,{customer_no:profile.customer_no}))?.root_customer_no : profile.customer_no
    if (!no) continue
    for (const email of profile.emails) {
      const key=JSON.stringify([no,email])
      const conflict=!!grants.get(key)?.conflict || profile.conflict_emails.some(e=>e.toLowerCase()===email)
      grants.set(key,{flow_cus_id:no,email_normalized:email,conflict})
    }
  }
  const claims=[...grants.values()]
  const rootEmails=new Map<string,string[]>()
  for (const {flow_cus_id:no,email_normalized:email} of claims) {
    const emails=rootEmails.get(no)??[]
    emails.push(email)
    rootEmails.set(no,emails)
  }
  const counts=new Map<string,number>()
  for (const {email_normalized:e} of claims) counts.set(e,(counts.get(e)??0)+1)
  // Retire only our own grants. Never reactivate an explicit operator revocation.
  await db.query(`WITH revoked AS (
    UPDATE public.d4u_customer_identity i SET status='revoked',is_primary=false,updated_at=now()
    FROM jsonb_to_recordset($1) c(customer_no text,emails text[],status text)
    WHERE i.customer_no=c.customer_no AND EXISTS (SELECT 1 FROM public.d4u_customer_profile p
      WHERE p.customer_no=i.customer_no AND p.source='legacy_flow_migration') AND i.source IN ('flow','flow_reconciled') AND i.verified_at IS NULL AND i.status='active'
      AND c.status='active' AND NOT i.email_normalized=ANY(c.emails)
    RETURNING i.customer_no,i.email_normalized,i.medusa_customer_id
  ) UPDATE public.d4u_flow_customer_email e SET email_status='revoked',is_primary=false,snapshot_at=now(),updated_at=now()
    FROM revoked r WHERE e.flow_cus_id=r.customer_no AND e.email_normalized=r.email_normalized
      AND e.source='flow_sync' AND e.email_status='active' AND e.linked_customer_id=r.medusa_customer_id`,
    [JSON.stringify(profiles.map(({customer_no,status})=>({customer_no,status,emails:rootEmails.get(customer_no)??[]})))])
  const vetoes=profiles.flatMap(p=>p.conflict_emails.map(e=>e.toLowerCase()))
  const winners=retiring.length || state.pending.length
    ?(await retireFlowShells(db,state,retiring,claims,true,ordered,vetoes)).winners:[]
  const denied=await blockedImportEmails(db,claims,state.owners)
  const create:SilentCustomer[]=[]
  const ownersToAttach:string[]=[]
  for (const {email_normalized:email,flow_cus_id:cus,conflict} of claims) {
    if (conflict || (counts.get(email)??0)>1) {
      await db.query(`UPDATE public.d4u_customer_identity SET status='conflict',is_primary=false,updated_at=now()
        WHERE customer_no IN (SELECT customer_no FROM public.d4u_customer_profile WHERE source='legacy_flow_migration' AND status='active')
          AND email_normalized=$1 AND source IN ('flow','flow_reconciled') AND verified_at IS NULL AND status='active'`,[email])
      // Without a negative identity a contested new mailbox would otherwise
      // look exactly like an unclaimed native account.
      await db.query(`INSERT INTO public.d4u_customer_identity(id,customer_no,email_normalized,status,source,snapshot_at)
        SELECT $1,customer_no,$3,'conflict','flow',now() FROM public.d4u_customer_profile
        WHERE customer_no=$2 AND source='legacy_flow_migration' AND status='active'
        ON CONFLICT(customer_no,email_normalized) DO NOTHING`,
        ['CID_'+randomBytes(16).toString('hex').toUpperCase(),cus,email])
      continue
    }
    const owner=silentOwner(state,email)
    if (denied.has(email) || owner.status!=='ok' || (owner.member?.prior_cus && owner.member.prior_cus!==cus)) continue
    const id=owner.member?.id??generateEntityId(undefined,'cus')
    const {rows}=await db.query(`INSERT INTO public.d4u_customer_identity AS i
        (id,customer_no,email_normalized,medusa_customer_id,source,snapshot_at,is_primary)
      SELECT $1,$2,$3,$4,'flow',now(),NOT EXISTS(SELECT 1 FROM public.d4u_customer_identity
        WHERE customer_no=$2 AND is_primary AND status='active')
      WHERE EXISTS (SELECT 1 FROM public.d4u_customer_profile
        WHERE customer_no=$2 AND source='legacy_flow_migration' AND status='active')
      ON CONFLICT(customer_no,email_normalized) DO UPDATE SET medusa_customer_id=excluded.medusa_customer_id,updated_at=now()
        WHERE i.source IN ('flow','legacy_flow_migration','flow_reconciled') AND i.status='active' AND i.verified_at IS NULL AND i.medusa_customer_id IS NULL
      RETURNING id`,['CID_'+randomBytes(16).toString('hex').toUpperCase(),cus,email,id])
    if (owner.member) ownersToAttach.push(id)
    if (rows.length && !owner.member) create.push({id,email,cus})
  }
  await insertSilentCustomers(db,create,randomUUID(),'flow-sync-v1')
  const affected=[...new Set([...winners,...active,...claims.map(c=>c.flow_cus_id)])]
  await refreshPrimary(db,affected)
  await syncFlowAccountMirrors(db,claims.filter(c=>!c.conflict && counts.get(c.email_normalized)===1))
  await attachFlowOrders(db,[...affected,...profiles.flatMap(p=>p.merged_into_customer_no?[p.merged_into_customer_no]:[])])
  await attachWebsiteOrders(db,ownersToAttach)
}

// Only accounts with pending orders need the full formal-order denial checks.
async function attachWebsiteOrders(db:Connection,ids:string[]) {
  if (!ids.length) return
  const {rows}=await db.query<{id:string,email:string}>(`SELECT i.medusa_customer_id id,i.email_normalized email
    FROM public.d4u_customer_identity i JOIN public.d4u_customer_profile p USING(customer_no)
    WHERE i.medusa_customer_id=ANY($1) AND i.status='active' AND p.source='legacy_flow_migration'
      AND EXISTS (SELECT 1 FROM public.d4u_order o JOIN public."order" n ON n.id=o.medusa_order_id
        WHERE o.customer_no IS NULL AND o.deleted_at IS NULL AND n.customer_id=i.medusa_customer_id)`,[ids])
  for (const {id,email} of rows) {
    const root=await resolveOrderRoot(db,{email,medusa_customer_id:id})
    if (!root?.active_medusa_customer_ids.includes(id)) continue
    await db.query(`UPDATE public.d4u_order o SET customer_no=$1,updated_at=now(),version=o.version+1
      WHERE o.customer_no IS NULL AND o.deleted_at IS NULL AND NOT o.is_test
        AND o.status NOT IN ('review','hold','draft')
        AND EXISTS (SELECT 1 FROM public."order" n WHERE n.customer_id=$2 AND ${nativeWebsiteOrder})
        AND EXISTS (SELECT 1 FROM public.d4u_customer_profile p
          WHERE p.customer_no=$1 AND p.status='active' AND p.source='legacy_flow_migration')`,
      [root.root_customer_no,id])
  }
}

export async function refreshPrimary(db:Connection,numbers:string[],preferred:string[]=[]) {
  // If the previous primary disappeared, promote only a Flow-owned, unverified row.
  await db.query(`WITH candidates AS (
      SELECT DISTINCT ON (i.customer_no) i.id FROM public.d4u_customer_identity i
      WHERE i.customer_no=ANY($1) AND i.customer_no IN (
        SELECT customer_no FROM public.d4u_customer_profile WHERE source='legacy_flow_migration')
        AND i.status='active' AND i.source IN ('flow','flow_reconciled') AND i.verified_at IS NULL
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
            AND old.medusa_customer_id=p.primary_medusa_customer_id
            AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity pending
              WHERE pending.email_normalized=old.email_normalized AND pending.status='conflict'))))
    UPDATE public.d4u_customer_profile p SET primary_medusa_customer_id=c.owner,updated_at=now(),version=version+1
    FROM choice c WHERE p.customer_no=c.customer_no AND p.primary_medusa_customer_id IS DISTINCT FROM c.owner`,
    [numbers])
}
