// Standalone CLI. No Medusa bootstrap, native customer writes, mail or events.
import { parseArgs } from 'node:util'
import { Client } from 'pg'
import type { Connection } from '../modules/customization/store'
import { ensureWebsiteCustomerProfile, syncCustomerNoSequence } from '../modules/customer-account/customer-master'
import { mailboxWhitespace } from '../modules/customer-account/flow-customer-candidates'
import { accountEmail } from '../shared/contracts/account'

async function transaction<T>(db:Connection,fn:()=>Promise<T>) {
  await db.query('BEGIN')
  try {
    const result = await fn()
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}

function* batches<T>(items:T[]) {
  for (let i=0;i<items.length;i+=500) yield items.slice(i,i+500)
}

type Node = {flow_cus_id:string,merged_into_cus_id:string|null}
function legacyRoots(nodes:Node[]) {
  const parents = new Map(nodes.map(n=>[n.flow_cus_id,n.merged_into_cus_id]))
  const roots = new Map<string,string>()
  for (const {flow_cus_id} of nodes) {
    let no = flow_cus_id
    const seen = new Set<string>()
    while (parents.get(no)) {
      if (seen.has(no) || seen.size>=63) throw new Error('Invalid legacy merge chain')
      seen.add(no)
      no = parents.get(no)!
    }
    if (!parents.has(no)) throw new Error('Missing legacy merge target')
    roots.set(flow_cus_id,no)
  }
  return roots
}

async function standalone(db:Connection) {
  const {rows} = await db.query<{id:string,email:string,display_name:string|null}>(`WITH mailboxes AS (
      SELECT id,has_account,lower(btrim(email,$1)) AS email,
        nullif(btrim(concat_ws(' ',first_name,last_name)),'') AS display_name,
        count(*) OVER (PARTITION BY lower(btrim(email,$1))) AS owners
      FROM public.customer WHERE deleted_at IS NULL
    )
    SELECT id,email,display_name FROM mailboxes c WHERE owners=1 AND has_account
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity WHERE medusa_customer_id=c.id)
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity WHERE email_normalized=c.email)
      AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email WHERE linked_customer_id=c.id)
      AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email WHERE email_normalized=c.email)
    ORDER BY id`,[mailboxWhitespace])
  return rows.filter(c=>{
    try { return accountEmail(c.email)===c.email } catch { return false }
  })
}

// A deterministic CID survives a subsequent move. Never overwrite website
// edits, or re-create an identity consumed by a logged merge on replay.
const identities = `INSERT INTO public.d4u_customer_identity
    (id,customer_no,email_normalized,medusa_customer_id,is_primary,status,source,source_id,snapshot_at)
  SELECT 'CID_'||substr(e.id,5),b.customer_no,e.email_normalized,e.linked_customer_id,
    b.is_primary AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity p
      WHERE p.customer_no=b.customer_no AND p.status='active' AND p.is_primary),
    CASE b.email_status WHEN 'conflict_multi_cus' THEN 'conflict' WHEN 'hold_overflow' THEN 'hold'
      ELSE b.email_status END, 'legacy_flow_migration',e.id,e.snapshot_at
  FROM jsonb_to_recordset($1::jsonb) b(id text,customer_no text,is_primary boolean,email_status text)
    JOIN public.d4u_flow_customer_email e USING(id)
  WHERE NOT EXISTS (SELECT 1 FROM public.d4u_customer_merge_log l WHERE l.from_customer_no=b.customer_no)
  ON CONFLICT (id) DO NOTHING RETURNING customer_no`

async function run(db:Connection,apply:boolean,includeStandalone:boolean) {
  const {rows:nodes} = await db.query<Node>(`SELECT flow_cus_id,merged_into_cus_id
    FROM public.d4u_flow_customer_staging ORDER BY flow_cus_id`)
  const roots = legacyRoots(nodes)
  const summary = {mode:apply?'apply':'dry-run',legacy_profiles:nodes.length,legacy_identities:0,
    standalone_candidates:0,profiles_inserted:0,identities_inserted:0,merged_links_updated:0,
    primary_links_updated:0,standalone_inserted:0}
  if (apply) {
    await syncCustomerNoSequence(db)
    for (const batch of batches(nodes)) {
      const {rows} = await db.query(`INSERT INTO public.d4u_customer_profile
        (customer_no,crm_id,display_name,phone,contact_channel,audit_status,source)
        SELECT flow_cus_id,crm_id,display_name,phone,contact_channel,audit_status,'legacy_flow_migration'
        FROM public.d4u_flow_customer_staging WHERE flow_cus_id=ANY($1)
        ON CONFLICT (customer_no) DO NOTHING RETURNING 1`,[batch.map(n=>n.flow_cus_id)])
      summary.profiles_inserted+=rows.length
    }
    for (const batch of batches(nodes.filter(n=>n.merged_into_cus_id))) {
      const {rows} = await db.query(`UPDATE public.d4u_customer_profile p
        SET status='merged',merged_into_customer_no=s.merged_into_cus_id,updated_at=now()
        FROM public.d4u_flow_customer_staging s WHERE p.customer_no=s.flow_cus_id AND p.customer_no=ANY($1)
        AND p.source='legacy_flow_migration' AND p.status='active' AND p.version=1 RETURNING 1`,
        [batch.map(n=>n.flow_cus_id)])
      summary.merged_links_updated+=rows.length
    }
  }
  const {rows:emails} = await db.query<{id:string,flow_cus_id:string,email_status:string,is_primary:boolean}>(`
    SELECT e.id,e.flow_cus_id,e.is_primary,
      CASE WHEN e.email_status='active' AND (
        count(*) OVER (PARTITION BY e.email_normalized)>1 OR
        (e.linked_customer_id IS NOT NULL AND
          count(*) FILTER (WHERE e.email_status='active') OVER (PARTITION BY e.linked_customer_id)>1)
      ) THEN 'conflict_multi_cus' ELSE e.email_status END AS email_status
    FROM public.d4u_flow_customer_email e
    JOIN public.d4u_flow_customer_staging s USING(flow_cus_id)
    ORDER BY e.is_primary DESC,(s.merged_into_cus_id IS NULL) DESC,e.flow_cus_id,e.id`)
  summary.legacy_identities = emails.length
  const primaries = new Set<string>()
  const plan = emails.map(e=>{
    // Keep non-active evidence at the original node, including duplicate
    // conflict mailboxes. Only a live identity follows a historical merge.
    const active = e.email_status==='active'
    const customer_no = active ? roots.get(e.flow_cus_id)! : e.flow_cus_id
    const is_primary = active && !primaries.has(customer_no)
    if (is_primary) primaries.add(customer_no)
    return {id:e.id,customer_no,is_primary,email_status:e.email_status}
  })
  if (apply) {
    for (const batch of batches(plan)) {
      summary.identities_inserted+=(await db.query(identities,[JSON.stringify(batch)])).rows.length
    }
    for (const batch of batches([...primaries])) {
      const {rows} = await db.query(`UPDATE public.d4u_customer_profile p
        SET primary_medusa_customer_id=i.medusa_customer_id,updated_at=now()
        FROM public.d4u_customer_identity i WHERE p.customer_no=i.customer_no AND p.customer_no=ANY($1)
        AND p.status='active' AND p.version=1 AND p.source='legacy_flow_migration'
        AND i.status='active' AND i.is_primary AND p.primary_medusa_customer_id IS DISTINCT FROM i.medusa_customer_id
        RETURNING 1`,[batch])
      summary.primary_links_updated+=rows.length
    }
  }
  // Avoid expensive recursive plans before autovacuum first sees the bulk load.
  if (summary.profiles_inserted>=500) await db.query('ANALYZE public.d4u_customer_profile')
  if (summary.identities_inserted>=500) await db.query('ANALYZE public.d4u_customer_identity')
  // The session gates cover only the legacy directory. Standalone customers
  // serialize independently with login, merge and identity writes.
  if (apply) {
    await db.query("SELECT pg_advisory_unlock_shared(hashtextextended('d4u-flow:customer-mirror',0))")
    await db.query("SELECT pg_advisory_unlock(hashtextextended('d4u:customer-backfill',0))")
  }
  const candidates = includeStandalone ? await standalone(db) : []
  summary.standalone_candidates = candidates.length
  if (apply) for (const c of candidates) {
    // Short transactions let sign-in proceed between customers. Recheck
    // under the login lock before allocating a number.
    const created = await transaction(db,async ()=>{
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('d4u-account:customer:'||$1,0))",[c.id])
      if ((await db.query('SELECT 1 FROM public.d4u_customer_identity WHERE medusa_customer_id=$1',[c.id])).rows.length)
        return false
      return !!await ensureWebsiteCustomerProfile(db,{email:c.email,medusa_customer_id:c.id,display_name:c.display_name})
    })
    if (created) {
      summary.standalone_inserted++
      summary.profiles_inserted++
      summary.identities_inserted++
    }
  }
  return summary
}

export async function backfillCustomerMaster(args:string[]) {
  const {values} = parseArgs({args,options:{
    apply:{type:'boolean'},'dry-run':{type:'boolean'},
    'include-standalone-medusa':{type:'boolean'},'no-include-standalone-medusa':{type:'boolean'},
  }})
  if (!process.env.DATABASE_URL || (values.apply && values['dry-run']) ||
      (values['include-standalone-medusa'] && values['no-include-standalone-medusa'])) throw new Error('Invalid arguments')
  const db = new Client({connectionString:process.env.DATABASE_URL})
  try {
    await db.connect()
    if (!values.apply) await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    else {
      await db.query("SELECT pg_advisory_lock(hashtextextended('d4u:customer-backfill',0))")
      await db.query("SELECT pg_advisory_lock_shared(hashtextextended('d4u-flow:customer-mirror',0))")
    }
    const result = await run(db,!!values.apply,!values['no-include-standalone-medusa'])
    if (!values.apply) await db.query('COMMIT')
    return result
  } finally { await db.end() }
}

if (require.main===module) backfillCustomerMaster(process.argv.slice(2))
  .then(summary=>console.log(JSON.stringify(summary)))
  .catch(()=>{console.error(JSON.stringify({error:'CUSTOMER_BACKFILL_FAILED'}));process.exitCode=1})
