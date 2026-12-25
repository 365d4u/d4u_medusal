import { insertSilentCustomers, lockAccountOwners, type SilentCustomer } from './silent-accounts'
import { blockedFlowProfiles } from './flow-profile-guard'
import { hasCustomerMaster } from './customer-root'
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

// Legacy importers must also honour a later manual denial or move in the master.
export async function blockedImportEmails(db:Connection, batch:{email_normalized:string,flow_cus_id:string}[],
  owners:Awaited<ReturnType<typeof lockAccountOwners>>['owners']) {
  const master = await hasCustomerMaster(db)
  const forbidden=master ? (await blockedFlowProfiles(db,batch.map(c=>c.flow_cus_id))).numbers : new Set<string>()
  const live = new Map(owners.filter(o=>!o.removed).map(o=>[o.email,o.id]))
  const input = batch.map(({email_normalized,flow_cus_id})=>({email_normalized,flow_cus_id,owner:live.get(email_normalized)}))
  const {rows} = await db.query<{email:string}>(`WITH batch AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) b(email_normalized text,flow_cus_id text,owner text)
    )
    SELECT b.email_normalized AS email FROM batch b JOIN public.d4u_flow_order_staging s
      ON s.flow_email_normalized=b.email_normalized WHERE s.audit_bucket='C1_MULTI_CUS'
    UNION ALL SELECT b.email_normalized FROM batch b JOIN public.d4u_flow_customer_email e USING(email_normalized)
      WHERE (e.email_status<>'revoked' OR e.flow_cus_id=b.flow_cus_id) AND
        (e.email_status<>'active' OR e.flow_cus_id<>b.flow_cus_id
          OR (e.linked_customer_id IS NOT NULL AND e.linked_customer_id IS DISTINCT FROM b.owner))
    UNION ALL SELECT b.email_normalized FROM batch b JOIN public.d4u_flow_customer_email e
      ON e.linked_customer_id=b.owner WHERE e.email_normalized<>b.email_normalized
    ${master ? `UNION ALL SELECT b.email_normalized FROM batch b JOIN public.d4u_customer_identity i USING(email_normalized)
      JOIN public.d4u_customer_profile p USING(customer_no)
      WHERE (i.status<>'revoked' OR i.customer_no=b.flow_cus_id OR NOT EXISTS (
          SELECT 1 FROM public.d4u_customer_identity live WHERE live.customer_no=b.flow_cus_id
            AND live.email_normalized=b.email_normalized AND live.status='active'))
        AND (i.status<>'active' OR p.status<>'active' OR i.customer_no<>b.flow_cus_id
          OR (i.medusa_customer_id IS NOT NULL AND i.medusa_customer_id IS DISTINCT FROM b.owner))
      UNION ALL SELECT b.email_normalized FROM batch b JOIN public.d4u_customer_identity i
        ON i.medusa_customer_id=b.owner WHERE i.email_normalized<>b.email_normalized
      UNION ALL SELECT b.email_normalized FROM batch b JOIN public.d4u_customer_profile p
        ON p.primary_medusa_customer_id=b.owner WHERE p.customer_no<>b.flow_cus_id
      UNION ALL SELECT b.email_normalized FROM batch b JOIN public.d4u_customer_profile p
        ON p.customer_no=b.flow_cus_id WHERE p.status<>'active'` : ''}`,[JSON.stringify(input)])
  return new Set([...rows.map(row=>row.email),
    ...batch.filter(c=>forbidden.has(c.flow_cus_id)).map(c=>c.email_normalized)])
}

// A directory import can follow the customer-master migration. Fill only
// existing exact grants here. The backfill owns profile creation and merges.
export async function attachImportedAccounts(db:Connection, links:{email:string,customer_id:string,cus:string}[]) {
  if (!links.length || !await hasCustomerMaster(db)) return
  await db.query(`WITH attached AS (
      UPDATE public.d4u_customer_identity i SET medusa_customer_id=l.customer_id,updated_at=now()
      FROM jsonb_to_recordset($1) l(email text,customer_id text,cus text)
      WHERE i.email_normalized=l.email AND i.customer_no=l.cus AND i.status='active' AND i.medusa_customer_id IS NULL
        AND i.source='legacy_flow_migration' AND EXISTS (SELECT 1 FROM public.d4u_customer_profile p
          WHERE p.customer_no=i.customer_no AND p.source='legacy_flow_migration' AND p.status='active')
      RETURNING i.customer_no,i.email_normalized,i.medusa_customer_id,i.is_primary,i.created_at,i.id
    ), preferred AS (
      SELECT DISTINCT ON (customer_no) customer_no,medusa_customer_id,email_normalized FROM attached
      ORDER BY customer_no,is_primary DESC,created_at,id
    )
    UPDATE public.d4u_customer_profile p SET primary_medusa_customer_id=a.medusa_customer_id,updated_at=now(),
      display_name=CASE WHEN p.version=1 AND p.display_name IS NULL
        THEN left(split_part(a.email_normalized,'@',1),100) ELSE p.display_name END
    FROM preferred a WHERE p.customer_no=a.customer_no AND p.status='active' AND p.primary_medusa_customer_id IS NULL`,
    [JSON.stringify(links)])
}

async function planBatch(db: Connection, batch: Candidate[], apply:boolean) {
  const emails = batch.map(c => c.email_normalized)
  const ids = batch.map(c => c.flow_cus_id)
  if (apply) await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('d4u-flow:customer-mirror',0))")
  const { owners, identities } = await lockAccountOwners(db,emails,ids,apply)

  const { rows:staged } = await db.query<Staged>(`
    SELECT id,flow_cus_id,flow_email_normalized,linked_customer_id,audit_bucket,link_source,issue_flags,
      last_synced_at <= $3 AND (source_updated_at IS NULL OR source_updated_at <= $3)
        AND source_key='flow:new_products:'||flow_product_no AS fresh
    FROM public.d4u_flow_order_staging
    WHERE flow_cus_id=ANY($1::text[]) OR flow_email_normalized=ANY($2::text[])
    ORDER BY id ${apply ? 'FOR UPDATE' : ''}`,[ids,emails,batch[0].snapshot_at])
  const blocked = await blockedImportEmails(db,batch,owners)
  const create: SilentCustomer[] = []
  const links: { id:string,customer_id:string,email:string,cus:string,b3:boolean }[] = []
  let skipped_guest = 0, blocked_conflict = 0, skipped_no_target = 0, reused = 0
  for (const candidate of batch) {
    const { email_normalized:email, flow_cus_id:cus } = candidate
    const matches = owners.filter(o => !o.removed && o.email === email)
    const [member] = matches
    if (blocked.has(email) || matches.length > 1) { blocked_conflict++; continue }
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
    else create.push({id:customer_id,email,cus})
    for (const row of target) links.push({id:row.id,customer_id,email,cus,b3:candidate.rule_source === 'B3_CLEAN'})
  }
  return {create, links, reused, skipped_guest, skipped_no_target, blocked_conflict}
}

async function writeBatch(db:Connection, plan:Awaited<ReturnType<typeof planBatch>>, batchId:string) {
  await insertSilentCustomers(db,plan.create,batchId,ruleVersion)
  await attachImportedAccounts(db,plan.links)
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
