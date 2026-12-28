// Standalone CLI. No Medusa bootstrap, mail or events.
import { revokeCustomer } from '../modules/customer-account/sessions'
import { syncCustomerAccounts } from '../modules/customer-account/customer-sync'
import { parseArgs } from 'node:util'
import { Client } from 'pg'
import type { Connection } from '../modules/customization/store'
import { blockedFlowProfiles } from '../modules/customer-account/flow-profile-guard'
import { ensureWebsiteCustomerProfile, syncCustomerNoSequence, websiteCusIssuanceEnabled } from '../modules/customer-account/customer-master'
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
  SELECT 'CID_'||substr(e.id,5),b.customer_no,e.email_normalized,NULL,
    b.is_primary AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity p
      WHERE p.customer_no=b.customer_no AND p.status='active' AND p.is_primary),
    CASE b.email_status WHEN 'conflict_multi_cus' THEN 'conflict' WHEN 'hold_overflow' THEN 'hold'
      ELSE b.email_status END, 'legacy_flow_migration',e.id,e.snapshot_at
  FROM jsonb_to_recordset($1::jsonb) b(id text,customer_no text,is_primary boolean,email_status text)
    JOIN public.d4u_flow_customer_email e USING(id)
  WHERE EXISTS (SELECT 1 FROM public.d4u_customer_profile p
      WHERE p.customer_no=b.customer_no AND p.source='legacy_flow_migration')
    AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_merge_log l WHERE l.from_customer_no=b.customer_no)
  ON CONFLICT DO NOTHING RETURNING customer_no`

type MirrorRow = {id:string,flow_cus_id:string,email_normalized:string,email_status:string,is_primary:boolean}
type MasterRow = {
  id:string,customer_no:string,email_normalized:string,source:string,source_id:string|null,
  status:string,is_primary:boolean
}
type Change = {id:string,source_id:string,email:string,customer_no:string,root:string,status:'active'|'revoked'}

// Compute both transitions against the same snapshot. A revocation in this
// batch must stop reserving the mailbox before the survivor is evaluated.
async function planDirectory(db:Connection,emails:MirrorRow[],roots:Map<string,string>) {
  const {rows:profiles} = await db.query<Node & {status:string}>(`SELECT customer_no AS flow_cus_id,
    merged_into_customer_no AS merged_into_cus_id,status FROM public.d4u_customer_profile`)
  const current = legacyRoots(profiles)
  const frozen = new Set(profiles.filter(p=>p.status==='hold').map(p=>p.flow_cus_id))
  const {rows:master} = await db.query<MasterRow>(`SELECT id,customer_no,email_normalized,source,source_id,
    status,is_primary FROM public.d4u_customer_identity`)
  const byEmail = new Map<string,MasterRow[]>()
  const mirror = new Map(emails.map(e=>[e.id,e]))
  const retired = new Set<string>()
  const changes:Change[] = []
  for (const i of master) {
    const group = byEmail.get(i.email_normalized) ?? []
    group.push(i)
    byEmail.set(i.email_normalized,group)
    const e = i.source_id && mirror.get(i.source_id)
    if (i.source!=='legacy_flow_migration' || !e || e.email_normalized!==i.email_normalized ||
        e.email_status!=='revoked' || (i.status==='revoked' && !i.is_primary)) continue
    retired.add(i.id)
    changes.push({id:i.id,source_id:e.id,email:i.email_normalized,customer_no:i.customer_no,
      root:current.get(i.customer_no)!,status:'revoked'})
  }
  const inserts:{id:string,customer_no:string,is_primary:boolean,email_status:string}[] = []
  const primaries = new Set<string>()
  let skipped_manual_overlap=0, blocked_promotions=0
  for (const e of emails) {
    const group = byEmail.get(e.email_normalized) ?? []
    const exact = group.filter(i=>i.source==='legacy_flow_migration' && i.source_id===e.id)
    const active = e.email_status==='active'
    const no = active ? roots.get(e.flow_cus_id)! : e.flow_cus_id
    const root = current.get(no) ?? no
    const overlap = group.some(i=>i.source!=='legacy_flow_migration' &&
      (i.customer_no===no || i.customer_no===e.flow_cus_id || i.customer_no===root))
    if (overlap) { skipped_manual_overlap++; continue }
    // The active-email unique index also forbids a second grant within
    // one merged family. Never overwrite a local hold or explicit revoke.
    const liveOther = group.some(i=>i!==exact[0] && i.status!=='revoked' && !retired.has(i.id))
    if (exact.length) {
      const [i] = exact
      if (active && i.status==='conflict') {
        if (exact.length>1 || frozen.has(root) || current.get(i.customer_no)!==root || liveOther ||
            group.some(other=>other!==i && other.customer_no===root)) { blocked_promotions++; continue }
        changes.push({id:i.id,source_id:e.id,email:i.email_normalized,customer_no:i.customer_no,root,status:'active'})
      }
      continue
    }
    if (group.some(i=>i.customer_no===no)) continue
    const is_primary = active && !liveOther && !primaries.has(no)
    if (is_primary) primaries.add(no)
    inserts.push({id:e.id,customer_no:no,is_primary,email_status:active && liveOther?'conflict_multi_cus':e.email_status})
  }
  return {inserts,changes,counts:{skipped_manual_overlap,blocked_promotions,
    revoked_synced:retired.size,promoted_from_conflict:changes.length-retired.size}}
}

// Lock in sign-in order. Invalidate old sessions even when the previous
// active grant had not yet cached its native ID. Keep revoked rows for audit.
async function reconcile(db:Connection,changes:Change[]) {
  const addresses = [...new Set(changes.map(c=>c.email))].sort()
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('d4u-account:email:'||email,0))
    FROM unnest($1::text[]) AS email ORDER BY email`,[addresses])
  const {rows:accounts} = await db.query<{id:string}>(`SELECT id FROM public.customer
    WHERE deleted_at IS NULL AND has_account AND lower(btrim(email,$2))=ANY($1)
    UNION SELECT medusa_customer_id FROM public.d4u_customer_identity WHERE id=ANY($3)
      AND medusa_customer_id IS NOT NULL ORDER BY id`,[addresses,mailboxWhitespace,changes.map(c=>c.id)])
  for (const {id} of accounts)
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('d4u-account:customer:'||$1,0))",[id])
  // Release the partial unique keys before granting them. A former conflict
  // must pass the normal account/credential checks before getting a link.
  for (const status of ['revoked','active']) {
    const batch = changes.filter(c=>c.status===status)
    if (!batch.length) continue
    const {rows} = await db.query(`UPDATE public.d4u_customer_identity i
      SET status=$2,is_primary=false,updated_at=now(),snapshot_at=e.snapshot_at,
        customer_no=CASE WHEN $2='active' THEN b.root ELSE i.customer_no END,
        verified_at=CASE WHEN $2='revoked' THEN i.verified_at END,
        medusa_customer_id=CASE WHEN $2='revoked' THEN i.medusa_customer_id END
      FROM jsonb_to_recordset($1) b(id text,source_id text,email text,customer_no text,root text)
      JOIN public.d4u_flow_customer_email e ON e.id=b.source_id AND e.email_normalized=b.email
      WHERE i.id=b.id AND i.customer_no=b.customer_no AND i.email_normalized=b.email
        AND i.source='legacy_flow_migration' AND i.source_id=e.id AND e.email_status=$2
        AND ($2='revoked' OR i.status='conflict') RETURNING 1`,[JSON.stringify(batch),status])
    if (rows.length!==batch.length) throw new Error('Directory changed during reconciliation')
  }
  for (const {id} of accounts) await revokeCustomer(db,id,'flow_identity_reconciled')
  return accounts.length
}

async function refreshProfiles(db:Connection,changes:Change[]) {
  const numbers = [...new Set(changes.flatMap(c=>[c.customer_no,c.root]))]
  await db.query(`WITH selected AS (
      SELECT DISTINCT ON (i.customer_no) i.id FROM public.d4u_customer_identity i
      JOIN public.d4u_flow_customer_email e ON e.id=i.source_id AND e.email_normalized=i.email_normalized
      WHERE i.customer_no=ANY($1) AND i.source='legacy_flow_migration' AND i.status='active' AND e.email_status='active'
        AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity p
          WHERE p.customer_no=i.customer_no AND p.is_primary AND p.status='active')
      ORDER BY i.customer_no,e.is_primary DESC,i.created_at,i.id
    )
    UPDATE public.d4u_customer_identity i SET is_primary=true,updated_at=now() FROM selected s WHERE i.id=s.id`,[numbers])
  await db.query(`UPDATE public.d4u_customer_profile p SET version=version+1,updated_at=now(),
    primary_medusa_customer_id=CASE WHEN p.status='active' THEN (
      SELECT i.medusa_customer_id FROM public.d4u_customer_identity i WHERE i.customer_no=p.customer_no
        AND i.status='active' ORDER BY i.is_primary DESC,i.created_at,i.id LIMIT 1) END,
    audit_status=CASE WHEN p.source<>'legacy_flow_migration' THEN p.audit_status
      WHEN EXISTS (SELECT 1 FROM public.d4u_customer_identity i WHERE i.customer_no=p.customer_no AND i.status='conflict')
        THEN 'conflict_multi_cus'
      WHEN EXISTS (SELECT 1 FROM public.d4u_customer_identity i WHERE i.customer_no=p.customer_no AND i.status='hold')
        THEN 'multi_email_overflow' ELSE 'clean' END
    WHERE p.customer_no=ANY($1)`,[numbers])
  return numbers.length
}

async function run(db:Connection,apply:boolean,includeStandalone:boolean) {
  const {rows:staged} = await db.query<Node>(`SELECT flow_cus_id,merged_into_cus_id
    FROM public.d4u_flow_customer_staging ORDER BY flow_cus_id`)
  const roots = legacyRoots(staged)
  const {numbers:blocked}=await blockedFlowProfiles(db,[...roots.keys()])
  const nodes=staged.filter(n=>!blocked.has(n.flow_cus_id) && !blocked.has(roots.get(n.flow_cus_id)!))
  const summary = {mode:apply?'apply':'dry-run',legacy_profiles:nodes.length,legacy_identities:0,
    standalone_candidates:0,profiles_inserted:0,identities_inserted:0,merged_links_updated:0,
    promoted_from_conflict:0,revoked_synced:0,skipped_manual_overlap:0,blocked_promotions:0,
    profiles_reconciled:0,accounts_invalidated:0,primary_links_updated:0,standalone_inserted:0,accounts_inserted:0,identities_updated:0,profile_names_updated:0}
  if (apply) {
    if (websiteCusIssuanceEnabled()) await syncCustomerNoSequence(db)
    for (const batch of batches(nodes)) {
      const {rows} = await db.query(`INSERT INTO public.d4u_customer_profile
        (customer_no,crm_id,display_name,phone,contact_channel,audit_status,source)
        SELECT flow_cus_id,crm_id,NULL,phone,contact_channel,audit_status,'legacy_flow_migration'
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
  const {rows:emails} = await db.query<MirrorRow>(`
    SELECT e.id,e.flow_cus_id,e.email_normalized,e.is_primary,
      CASE WHEN e.email_status='active' AND (
        count(*) FILTER (WHERE e.email_status<>'revoked') OVER (PARTITION BY e.email_normalized)>1 OR
        (e.linked_customer_id IS NOT NULL AND
          count(*) FILTER (WHERE e.email_status='active') OVER (PARTITION BY e.linked_customer_id)>1)
      ) THEN 'conflict_multi_cus' ELSE e.email_status END AS email_status
    FROM public.d4u_flow_customer_email e
    JOIN public.d4u_flow_customer_staging s USING(flow_cus_id) WHERE e.flow_cus_id=ANY($1)
    ORDER BY e.is_primary DESC,(s.merged_into_cus_id IS NULL) DESC,e.flow_cus_id,e.id`,[nodes.map(n=>n.flow_cus_id)])
  summary.legacy_identities = emails.length
  const {inserts,changes,counts} = await planDirectory(db,emails,roots)
  Object.assign(summary,counts)
  if (apply) await transaction(db,async()=>{
    await db.query("SET LOCAL lock_timeout = '5s'")
    if (changes.length) summary.accounts_invalidated = await reconcile(db,changes)
    for (const batch of batches(inserts)) {
      summary.identities_inserted+=(await db.query(identities,[JSON.stringify(batch)])).rows.length
    }
    if (changes.length) summary.profiles_reconciled = await refreshProfiles(db,changes)
  })
  // Avoid expensive recursive plans before autovacuum first sees the bulk load.
  if (summary.profiles_inserted>=500) await db.query('ANALYZE public.d4u_customer_profile')
  if (summary.identities_inserted>=500) await db.query('ANALYZE public.d4u_customer_identity')
  // The session gates cover only the legacy directory. Standalone customers
  // serialize independently with login, merge and identity writes.
  if (apply) {
    const synced = await syncCustomerAccounts(db,true,true)
    summary.primary_links_updated=synced.primary_links_updated
    summary.accounts_inserted=synced.accounts_inserted
    summary.identities_updated=synced.identities_updated
    summary.profile_names_updated=synced.profile_names_updated
    await db.query("SELECT pg_advisory_unlock_shared(hashtextextended('d4u-flow:customer-mirror',0))")
    await db.query("SELECT pg_advisory_unlock(hashtextextended('d4u:customer-backfill',0))")
  }
  const candidates = includeStandalone ? await standalone(db) : []
  summary.standalone_candidates = candidates.length
  if (apply && websiteCusIssuanceEnabled()) for (const c of candidates) {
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
