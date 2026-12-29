import type { Connection } from '../customization/store'
import { emailLocalPart } from './customer-name'
import { mailboxWhitespace } from './flow-customer-candidates'

const mailbox = 'lower(btrim(email,$1))'
type Customer = { id:string, email:string, has_account:boolean, removed:boolean, prior_cus:string|null }

export async function lockAccountOwners(db:Connection, emails:string[], ids:string[], apply:boolean) {
  // READ COMMITTED needs a separate statement *after* acquiring these locks to see
  // a racing OTP claim or guest deposit. Use the same lock key and a fixed order.
  if (apply) await db.query(`SELECT pg_advisory_xact_lock(hashtextextended(key,0))
    FROM unnest($1::text[]) WITH ORDINALITY AS keys(key,ord) ORDER BY ord`,[emails.map(e => 'd4u-account:email:'+e)])
  const { rows:owners } = await db.query<Customer>(`
    SELECT id,${mailbox} AS email,has_account,deleted_at IS NOT NULL AS removed,
      CASE WHEN metadata->>'source'='flow_import' THEN metadata->>'flow_cus_id' END AS prior_cus
    FROM public.customer WHERE ${mailbox}=ANY($2::text[]) OR
      (metadata->>'source'='flow_import' AND metadata->>'flow_cus_id'=ANY($3::text[]))
    ORDER BY id ${apply ? 'FOR UPDATE' : ''}`,[mailboxWhitespace,emails,ids])

  // Do not take over a mailbox reserved by an orphaned or differently bound credential.
  const { rows:identities } = await db.query<{address:string,owner:string|null}>(`
    SELECT lower(btrim(p.entity_id,$1)) AS address,a.app_metadata->>'customer_id' AS owner
    FROM public.provider_identity p LEFT JOIN public.auth_identity a
      ON a.id=p.auth_identity_id AND a.deleted_at IS NULL
    WHERE p.deleted_at IS NULL AND p.provider='customer-emailpass' AND lower(btrim(p.entity_id,$1))=ANY($2::text[])
    UNION ALL SELECT email_normalized,customer_id FROM public.d4u_customer_auth_identity
    WHERE deleted_at IS NULL AND email_normalized=ANY($2::text[])`,[mailboxWhitespace,emails])
  return { owners, identities }
}

export async function lockNativeOwners(db:Connection,ids:string[]) {
  if (!ids.length) return
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('d4u-account:customer:'||id,0))
    FROM unnest($1::text[]) id ORDER BY id`,[ids])
}

// A guest must prove mailbox ownership before promotion. Never assign an
// orphaned password or Google identity to a newly generated customer.
export function silentOwner(state:Awaited<ReturnType<typeof lockAccountOwners>>, email:string) {
  const matches = state.owners.filter(o=>!o.removed && o.email===email)
  const [member] = matches
  if (matches.length>1 || state.identities.some(i=>i.address===email && (!member || i.owner!==member.id)))
    return {status:'conflict'} as const
  if (member && !member.has_account) return {status:'guest'} as const
  return {status:'ok',member} as const
}

export type SilentCustomer = {id:string,email:string,cus:string,source?:'admin_manual'|'website'}
export async function insertSilentCustomers(db:Connection, create:SilentCustomer[],
  batchId:string, version:string) {
  if (create.length) {
    const result = await db.query(`
      INSERT INTO public.customer (id,email,first_name,last_name,phone,has_account,metadata)
      SELECT id,email,first_name,NULL,NULL,true,
        CASE WHEN source IS NOT NULL THEN jsonb_build_object('source',source)
        ELSE jsonb_build_object('source','flow_import','flow_cus_id',cus,'imported_at',now(),
          'batch_id',$2::text,'rule_version',$3::text) END
      FROM jsonb_to_recordset($1::jsonb) c(id text,email text,first_name text,cus text,source text)
      RETURNING id`,[JSON.stringify(create.map(c=>({...c,first_name:emailLocalPart(c.email)}))),batchId,version])
    if (result.rows.length !== create.length) throw new Error('Incomplete customer insert')
    const duplicate = await db.query(`SELECT 1 FROM public.customer WHERE deleted_at IS NULL
      AND ${mailbox}=ANY($2::text[]) GROUP BY ${mailbox} HAVING count(*)>1 LIMIT 1`,
      [mailboxWhitespace,create.map(c=>c.email)])
    if (duplicate.rows.length) throw new Error('Concurrent account conflict')
  }
}
