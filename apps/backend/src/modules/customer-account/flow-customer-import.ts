import { generateEntityId } from '@medusajs/framework/utils'
import type { Connection } from '../customization/store'
import { mailboxWhitespace, validateCustomers, type FlowCustomerCandidate } from './flow-customer-candidates'

type Options = { apply?:boolean, limit?:number, batchId?:string }
type Candidate = ReturnType<typeof validateCustomers>[number]
const ruleVersion = 'flow-single-email-v1'
const batchSize = 50
const mailbox = 'lower(btrim(email,$1))'

async function conflicts(db: Connection, emails:string[]) {
  const { rows:[row] } = await db.query<{groups:number, affected:number}>(`
    SELECT count(*)::int AS groups,count(*) FILTER (WHERE address=ANY($2::text[]))::int AS affected
    FROM (SELECT ${mailbox} AS address FROM public.customer
      WHERE deleted_at IS NULL AND ${mailbox}<>'' GROUP BY 1 HAVING count(*)>1) duplicates`,
  [mailboxWhitespace,emails])
  return row
}

type Customer = { id:string, email:string, has_account:boolean, removed:boolean, prior_cus:string|null }
type Staged = {
  id:string, flow_cus_id:string, flow_email_normalized:string|null, linked_customer_id:string|null,
  audit_bucket:string, link_source:string, fresh:boolean, issue_flags:string[]
}

function eligible(s: Staged, c: Candidate) {
  if (s.link_source !== 'unlinked' || s.linked_customer_id !== null || !s.fresh ||
      s.issue_flags.some(flag => ['bad_order_no','multi_email_in_field','multi_cus_same_email','multi_medusa_same_email',
        'invalid_customer_no','missing_email','no_customer_no'].includes(flag))) return false
  if (c.rule_source === 'B3_CLEAN') {
    // A malformed original mailbox isn't present in staging. Only accept this bucket
    // from the trusted full-directory export, never from an arbitrary owner-only join.
    return s.audit_bucket === 'B3_BAD_EMAIL' && s.flow_email_normalized === null && s.issue_flags.includes('bad_email')
  }
  return (s.audit_bucket === 'B2_NOT_IN_MEDUSA' || s.audit_bucket === 'B2_GUEST_ONLY') &&
    s.flow_email_normalized === c.email_normalized && !s.issue_flags.includes('bad_email')
}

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

async function planBatch(db: Connection, batch: Candidate[], apply:boolean) {
  const emails = batch.map(c => c.email_normalized)
  const ids = batch.map(c => c.flow_cus_id)
  const { owners, identities } = await lockAccountOwners(db,emails,ids,apply)

  const { rows:staged } = await db.query<Staged>(`
    SELECT id,flow_cus_id,flow_email_normalized,linked_customer_id,audit_bucket,link_source,issue_flags,
      last_synced_at <= $3 AND (source_updated_at IS NULL OR source_updated_at <= $3)
        AND source_key='flow:new_products:'||flow_product_no AS fresh
    FROM public.d4u_flow_order_staging
    WHERE flow_cus_id=ANY($1::text[]) OR flow_email_normalized=ANY($2::text[])
    ORDER BY id ${apply ? 'FOR UPDATE' : ''}`,[ids,emails,batch[0].snapshot_at])
  const create: { id:string,email:string,first_name:string|null,cus:string }[] = []
  const links: { id:string,customer_id:string,email:string,cus:string,b3:boolean }[] = []
  let skipped_guest = 0, blocked_conflict = 0, skipped_no_target = 0, reused = 0
  for (const candidate of batch) {
    const { email_normalized:email, flow_cus_id:cus } = candidate
    const matches = owners.filter(o => !o.removed && o.email === email)
    const [member] = matches
    if (matches.length > 1) { blocked_conflict++; continue }
    if (member && !member.has_account) { skipped_guest++; continue }
    const group = staged.filter(s => s.flow_cus_id === cus)
    const target = group.filter(s => eligible(s,candidate))
    if (!target.length) { skipped_no_target++; continue }
    if (owners.some(o => (o.prior_cus === cus && o.email !== email) ||
          (o.email === email && (o.removed || (o.prior_cus && o.prior_cus !== cus)))) ||
        identities.some(i => i.address === email && (!member || i.owner !== member.id)) ||
        staged.some(s => s.flow_email_normalized === email && s.flow_cus_id !== cus) ||
        group.some(s => (s.flow_email_normalized !== null && s.flow_email_normalized !== email) ||
          (s.linked_customer_id !== null && s.linked_customer_id !== member?.id) ||
          s.audit_bucket.startsWith('C'))) {
      blocked_conflict++
      continue
    }
    const customer_id = member?.id ?? generateEntityId(undefined,'cus')
    if (member) reused++
    else create.push({id:customer_id,email,first_name:candidate.display_name_safe,cus})
    for (const row of target) links.push({id:row.id,customer_id,email,cus,b3:candidate.rule_source === 'B3_CLEAN'})
  }
  return {create, links, reused, skipped_guest, skipped_no_target, blocked_conflict}
}

export async function insertSilentCustomers(db:Connection, create:{id:string,email:string,first_name:string|null,cus:string}[],
  batchId:string, version:string) {
  if (create.length) {
    const result = await db.query(`
      INSERT INTO public.customer (id,email,first_name,last_name,phone,has_account,metadata)
      SELECT id,email,first_name,NULL,NULL,true,
        jsonb_build_object('source','flow_import','flow_cus_id',cus,'imported_at',now(),
          'batch_id',$2::text,'rule_version',$3::text)
      FROM jsonb_to_recordset($1::jsonb) c(id text,email text,first_name text,cus text)
      RETURNING id`,[JSON.stringify(create),batchId,version])
    if (result.rows.length !== create.length) throw new Error('Incomplete customer insert')
  }
}

async function writeBatch(db:Connection, plan:Awaited<ReturnType<typeof planBatch>>, batchId:string) {
  await insertSilentCustomers(db,plan.create,batchId,ruleVersion)
  if (plan.links.length) {
    const result = await db.query(`
      UPDATE public.d4u_flow_order_staging s SET
        flow_email_normalized=c.email,linked_customer_id=c.customer_id,link_source='auto_email',
        audit_bucket='A1_LINKED',updated_at=now(),
        issue_flags=CASE WHEN c.b3 THEN (s.issue_flags - 'bad_email' - 'b3_normalized') || '["b3_normalized"]'::jsonb
          ELSE s.issue_flags END
      FROM jsonb_to_recordset($1::jsonb) c(id text,customer_id text,email text,cus text,b3 boolean)
      WHERE s.id=c.id AND s.flow_cus_id=c.cus AND s.link_source='unlinked' AND s.linked_customer_id IS NULL
        AND ((c.b3 AND s.audit_bucket='B3_BAD_EMAIL' AND s.flow_email_normalized IS NULL)
          OR (NOT c.b3 AND s.audit_bucket IN ('B2_NOT_IN_MEDUSA','B2_GUEST_ONLY') AND s.flow_email_normalized=c.email))
      RETURNING s.id`,[JSON.stringify(plan.links)])
    if (result.rows.length !== plan.links.length) throw new Error('Incomplete staging update')
  }
}

// Requires a pinned connection. A limit always selects the same sorted prefix on replay.
export async function importFlowCustomers(db:Connection, input:FlowCustomerCandidate[], options:Options = {}) {
  const apply = options.apply === true
  const { limit, batchId } = options
  if ((apply && !batchId) || (batchId !== undefined && !/^[A-Za-z0-9_-]{1,80}$/.test(batchId)) ||
      (limit !== undefined && (!Number.isSafeInteger(limit) || limit <= 0))) throw new Error('Invalid batch options')
  const selected = validateCustomers(input).slice(0,limit)
  const emails = selected.map(row => row.email_normalized)
  const before = await conflicts(db,emails)
  const summary = {
    mode:apply ? 'apply' : 'dry-run', total_input:input.length, selected:selected.length,
    c2_groups_before:before.groups, c2_groups:before.groups, stopped:before.groups !== 0,
    blocked_conflict:before.affected, skipped_guest:0, skipped_no_target:0, reused:0,
    planned_insert:0, planned_link:0, planned_b3_link:0, inserted:0, linked:0, b3_linked:0,
  }
  for (let start=0; !summary.stopped && start<selected.length; start+=batchSize) {
    const batch = selected.slice(start,start+batchSize)
    await db.query(apply ? 'BEGIN ISOLATION LEVEL READ COMMITTED' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    try {
      await db.query("SET LOCAL lock_timeout = '3s'")
      const plan = await planBatch(db,batch,apply)
      if (apply) {
        await writeBatch(db,plan,batchId!)
        // Writers outside the account lock (e.g. native guest carts) can race this batch.
        const check = await conflicts(db,batch.map(row => row.email_normalized))
        if (check.groups) {
          await db.query('ROLLBACK')
          summary.stopped = true
          summary.blocked_conflict += check.affected
          break
        }
      }
      await db.query('COMMIT')
      summary.blocked_conflict += plan.blocked_conflict
      summary.skipped_guest += plan.skipped_guest
      summary.skipped_no_target += plan.skipped_no_target
      summary.reused += plan.reused
      summary.planned_insert += plan.create.length
      summary.planned_link += plan.links.length
      const b3 = plan.links.filter(row => row.b3).length
      summary.planned_b3_link += b3
      if (apply) {
        summary.inserted += plan.create.length
        summary.linked += plan.links.length
        summary.b3_linked += b3
      }
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    }
  }
  summary.c2_groups = (await conflicts(db,emails)).groups
  if (summary.c2_groups !== 0) summary.stopped = true
  return summary
}
