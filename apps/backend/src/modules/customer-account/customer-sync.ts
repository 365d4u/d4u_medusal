import { randomUUID } from 'node:crypto'
import { generateEntityId } from '@medusajs/framework/utils'
import type { Connection } from '../customization/store'
import { emailLocalPart } from './customer-name'
import { flowMailbox } from './flow-customer-candidates'
import { insertSilentCustomers, lockAccountOwners, silentOwner, type SilentCustomer } from './silent-accounts'

type Profile = {
  customer_no:string, source:'legacy_flow_migration'|'admin_manual'|'website',
  display_name:string|null, primary_medusa_customer_id:string|null, version:number
}
type Identity = {
  id:string, customer_no:string, email:string, medusa_customer_id:string|null,
  linked_customer_id:string|null, family:string[], denied:boolean
}

// Use the same family boundary as the account reader, including legacy grants
// that still point at a merged child. Never copy a staging ID on trust.
const candidates = `WITH RECURSIVE family AS (
    SELECT customer_no AS root,customer_no,1 AS depth FROM public.d4u_customer_profile
      WHERE customer_no=ANY($1) AND status='active'
    UNION ALL
    SELECT f.root,p.customer_no,f.depth+1 FROM family f JOIN public.d4u_customer_profile p
      ON p.merged_into_customer_no=f.customer_no WHERE f.depth<64
  ), families AS (SELECT root,array_agg(customer_no) AS nos FROM family GROUP BY root)
  SELECT i.id,i.customer_no,i.email_normalized AS email,i.medusa_customer_id,f.nos AS family,
    e.linked_customer_id,
    (EXISTS (SELECT 1 FROM public.d4u_customer_identity other
        WHERE other.email_normalized=i.email_normalized AND other.id<>i.id AND other.status<>'revoked')
      OR (e.id IS NULL AND EXISTS (SELECT 1 FROM public.d4u_flow_customer_email old
        WHERE old.email_normalized=i.email_normalized AND old.email_status='revoked' AND old.flow_cus_id=ANY(f.nos)))
      OR EXISTS (SELECT 1 FROM public.d4u_flow_order_staging o
        WHERE o.flow_email_normalized=i.email_normalized
          AND (o.audit_bucket='C1_MULTI_CUS' OR NOT o.flow_cus_id=ANY(f.nos)))
      OR count(e.id) OVER (PARTITION BY i.id)>1
      OR ($2 AND (e.id IS NULL OR i.source_id IS DISTINCT FROM e.id))
      OR (e.id IS NOT NULL AND (e.email_status<>'active' OR NOT e.flow_cus_id=ANY(f.nos)
        OR (e.crm_id IS NOT NULL AND e.crm_id IS DISTINCT FROM s.crm_id)))) AS denied
  FROM public.d4u_customer_identity i JOIN families f ON f.root=i.customer_no
  LEFT JOIN public.d4u_flow_customer_email e ON e.email_normalized=i.email_normalized AND e.email_status<>'revoked'
  LEFT JOIN public.d4u_flow_customer_staging s ON s.flow_cus_id=e.flow_cus_id
  WHERE i.status='active' AND (NOT $2 OR i.source='legacy_flow_migration')
  ORDER BY i.customer_no,i.is_primary DESC,i.created_at,i.id`

type Link = {id:string,customer_no:string,customer_id:string,name:string}
async function importedNames(db:Connection, links:Link[], apply:boolean) {
  // Only accounts originally created by Flow are eligible. An edited name
  // needs evidence of the old imported text. A Google link always wins.
  const targets = `jsonb_to_recordset($1) l(customer_no text,customer_id text,name text)
    JOIN public.d4u_customer_profile p USING(customer_no)
    LEFT JOIN public.d4u_flow_customer_staging s ON s.flow_cus_id=p.customer_no
    WHERE c.id=l.customer_id AND c.deleted_at IS NULL AND c.has_account
      AND p.source='legacy_flow_migration' AND c.metadata->>'source'='flow_import'
      AND (c.first_name,c.last_name) IS DISTINCT FROM (l.name,NULL::text)
      AND (nullif(btrim(c.first_name),'') IS NULL OR (c.first_name<>l.name AND
        (c.first_name IN (p.display_name,s.display_name) OR c.updated_at=c.created_at)))
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_auth_identity g
        WHERE g.customer_id=c.id AND g.provider='google' AND g.deleted_at IS NULL)`
  const sql = apply ? `UPDATE public.customer c SET first_name=l.name,last_name=NULL,updated_at=now() FROM ${targets} RETURNING 1`
    : `SELECT 1 FROM public.customer c, ${targets}`
  return (await db.query(sql,[JSON.stringify(links)])).rows.length
}

// A pinned connection holds both directory gates across batches. Mailbox locks
// are transaction-local, so a large import doesn't exhaust advisory lock slots.
export async function syncCustomerAccounts(db:Connection,apply:boolean,backfill=false) {
  const batchId = randomUUID()
  const summary = {planned_accounts:0,planned_links:0,planned_primary_links:0,planned_profile_names:0,
    planned_customer_names:0,accounts_inserted:0,identities_updated:0,primary_links_updated:0,
    profile_names_updated:0,customer_names_updated:0,skipped_guest:0,blocked_conflict:0}
  const {rows} = await db.query<{customer_no:string}>(`SELECT customer_no FROM public.d4u_customer_profile
    WHERE ($1=false OR source='legacy_flow_migration') ORDER BY customer_no`,[backfill])
  for (let start=0;start<rows.length;start+=500) {
    const numbers = rows.slice(start,start+500).map(p=>p.customer_no)
    if (apply) await db.query('BEGIN')
    try {
      if (apply) await db.query("SET LOCAL lock_timeout = '5s'")
      const {rows:mailboxes} = await db.query<{email:string}>(`SELECT email_normalized AS email
        FROM public.d4u_customer_identity WHERE customer_no=ANY($1) AND status='active' ORDER BY email_normalized`,[numbers])
      const state = await lockAccountOwners(db,mailboxes.map(m=>m.email),[],apply)
      const {rows:profiles} = await db.query<Profile>(`SELECT customer_no,source,display_name,primary_medusa_customer_id,version
        FROM public.d4u_customer_profile
        WHERE customer_no=ANY($1) ORDER BY customer_no ${apply?'FOR UPDATE':''}`,[numbers])
      const byNo = new Map(profiles.map(p=>[p.customer_no,p]))
      const {rows:identities} = await db.query<Identity>(candidates,[numbers,backfill])
      const {rows:reserved} = await db.query<{id:string,email:string|null,no:string|null}>(`
        SELECT medusa_customer_id AS id,email_normalized AS email,
          CASE WHEN status<>'revoked' THEN customer_no END AS no
          FROM public.d4u_customer_identity WHERE medusa_customer_id=ANY($1)
        UNION ALL SELECT primary_medusa_customer_id,NULL,customer_no FROM public.d4u_customer_profile
          WHERE primary_medusa_customer_id=ANY($1)
        UNION ALL SELECT linked_customer_id,email_normalized,CASE WHEN email_status<>'revoked' THEN flow_cus_id END
          FROM public.d4u_flow_customer_email
          WHERE linked_customer_id=ANY($1)`,[state.owners.map(o=>o.id)])
      const create:SilentCustomer[] = [], links:Link[] = [], existing:Link[] = []
      const names = new Map<string,string>(), primary = new Map<string,string>()
      for (const i of identities) {
        const {email,customer_no:no} = i
        if (i.denied || flowMailbox(email)!==email) { summary.blocked_conflict++; continue }
        const owner = silentOwner(state,email)
        const member = owner.status==='ok' ? owner.member : undefined
        if (owner.status==='conflict' || (i.medusa_customer_id && i.medusa_customer_id!==member?.id) ||
            (i.linked_customer_id && i.linked_customer_id!==member?.id) ||
            (member?.prior_cus && !i.family.includes(member.prior_cus)) ||
            reserved.some(r=>r.id===member?.id && ((r.email && r.email!==email) || (r.no && !i.family.includes(r.no))))) {
          summary.blocked_conflict++
          continue
        }
        const name = emailLocalPart(email)
        if (!names.has(no)) names.set(no,name)
        if (owner.status==='guest') { summary.skipped_guest++; continue }
        const customer_id = member?.id ?? generateEntityId(undefined,'cus')
        const source = byNo.get(no)!.source
        if (!member) create.push({id:customer_id,email,cus:no,source:source==='legacy_flow_migration'?undefined:source})
        const link = {id:i.id,customer_no:no,customer_id,name}
        if (member) existing.push(link)
        if (!i.medusa_customer_id) links.push(link)
        if (!primary.has(no)) primary.set(no,customer_id)
      }
      const changes = profiles.flatMap(p=>{
        const no = p.customer_no
        const name = p.source==='legacy_flow_migration' && (!backfill || (p.version===1 && p.display_name===null))
          ? names.get(no) ?? null : p.display_name
        const id = p.primary_medusa_customer_id ?? primary.get(no) ?? null
        if (id===p.primary_medusa_customer_id && name===p.display_name) return []
        if (id!==p.primary_medusa_customer_id) summary.planned_primary_links++
        if (name!==p.display_name) summary.planned_profile_names++
        return [{customer_no:no,name,id}]
      })
      summary.planned_accounts+=create.length
      summary.planned_links+=links.length
      if (!backfill && existing.length) summary.planned_customer_names+=await importedNames(db,existing,apply)
      if (!apply) continue
      await insertSilentCustomers(db,create,batchId,'customer-master-v1')
      if (links.length) {
        const linked = await db.query(`UPDATE public.d4u_customer_identity i SET medusa_customer_id=l.customer_id,updated_at=now()
          FROM jsonb_to_recordset($1) l(id text,customer_no text,customer_id text)
          WHERE i.id=l.id AND i.customer_no=l.customer_no AND i.status='active' AND i.medusa_customer_id IS NULL RETURNING 1`,
          [JSON.stringify(links)])
        if (linked.rows.length!==links.length) throw new Error('Customer ownership changed')
      }
      if (changes.length) await db.query(`UPDATE public.d4u_customer_profile p SET display_name=c.name,
        primary_medusa_customer_id=c.id,updated_at=now(),version=version+$2
        FROM jsonb_to_recordset($1) c(customer_no text,name text,id text) WHERE p.customer_no=c.customer_no`,
        [JSON.stringify(changes),backfill?0:1])
      await db.query('COMMIT')
    } catch (error) {
      if (apply) await db.query('ROLLBACK')
      throw error
    }
  }
  if (apply) {
    summary.accounts_inserted=summary.planned_accounts
    summary.identities_updated=summary.planned_links
    summary.primary_links_updated=summary.planned_primary_links
    summary.profile_names_updated=summary.planned_profile_names
    summary.customer_names_updated=summary.planned_customer_names
  }
  return summary
}
