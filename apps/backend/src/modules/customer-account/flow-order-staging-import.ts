import { randomBytes } from 'node:crypto'
import { flowMailbox as mailbox, mailboxWhitespace } from './flow-customer-candidates'
import type { Connection } from '../customization/store'
import { type FlowProduct, projectFlowProduct } from './flow-order-staging-projection'

const buckets = [
  'A1_LINKED', 'B1_NO_EMAIL', 'B2_NOT_IN_MEDUSA', 'B2_GUEST_ONLY', 'B3_BAD_EMAIL',
  'C1_MULTI_CUS', 'C2_MULTI_MEDUSA', 'C3_MULTI_EMAIL', 'NO_CUSTOMER_NO', 'BAD_ORDER_NO',
] as const
type Bucket = typeof buckets[number]
type AccountMatch = { mailbox: string, n: number, id: string, registered: boolean }

function identity(row: FlowProduct) {
  const raw = row.email ?? ''
  const owner = row.customer_no?.trim() || null
  const cus = owner && /^CUS\d+$/i.test(owner) ? owner.toUpperCase() : owner
  // Same separators as Flow's active_customers lookup. Tokens detect collisions only.
  const addresses = new Set(raw.split(/[\s,;/，；、]+/).map(mailbox).filter((s): s is string => !!s))
  return { cus, addresses, normalized:mailbox(raw), empty:!raw.trim() }
}

type Candidate = ReturnType<typeof projectFlowProduct> & ReturnType<typeof identity>

export function isFlowTestProduct(row: FlowProduct) {
  return row.product_no.startsWith('TEST_WEB_') && row.product_name?.startsWith('[Test]')
}

// Finish the whole-file identity pass before the first commit. Owners can be pages apart.
async function prepare(input: AsyncIterable<FlowProduct> | Iterable<FlowProduct>) {
  const keys = new Set<string>()
  const owners = new Map<string,string>()
  const shared = new Set<string>()
  const byCustomer = new Map<string,string>()
  const mixed = new Set<string>()
  const rows: Candidate[] = []
  let excluded = 0
  for await (const row of input) {
    if (typeof row?.product_no !== 'string' || keys.has(row.product_no) ||
        (row.email != null && typeof row.email !== 'string') ||
        (row.customer_no != null && typeof row.customer_no !== 'string') ||
        (row.multi_cus_same_email != null && typeof row.multi_cus_same_email !== 'boolean')) {
      throw new Error('Invalid snapshot or duplicate source key')
    }
    keys.add(row.product_no)
    if (isFlowTestProduct(row)) {
      excluded++
      continue
    }
    const candidate = { ...projectFlowProduct(row), ...identity(row) }
    const { cus, addresses, flags } = candidate
    if (row.multi_cus_same_email) flags.add('multi_cus_same_email')
    if (cus) {
      const signature = [...addresses].sort().join(' ')
      if (byCustomer.has(cus) && byCustomer.get(cus) !== signature) mixed.add(cus)
      byCustomer.set(cus,signature)
      for (const email of addresses) {
        if (owners.has(email) && owners.get(email) !== cus) shared.add(email)
        owners.set(email,cus)
      }
    }
    rows.push(candidate)
  }
  for (const row of rows) {
    if ([...row.addresses].some(email => shared.has(email))) row.flags.add('multi_cus_same_email')
    if (row.addresses.size > 1 || (row.cus && mixed.has(row.cus))) row.flags.add('multi_email_in_field')
  }
  return { rows, excluded }
}

function classify(row: Candidate, match?: AccountMatch): Bucket {
  const { flags, cus } = row
  if (flags.has('bad_order_no')) return 'BAD_ORDER_NO'
  if (flags.has('multi_cus_same_email') || (cus && !/^CUS\d+$/.test(cus))) return 'C1_MULTI_CUS'
  if (flags.has('multi_email_in_field')) return 'C3_MULTI_EMAIL'
  if (!cus) return 'NO_CUSTOMER_NO'
  if (row.empty) return 'B1_NO_EMAIL'
  if (!row.normalized) return 'B3_BAD_EMAIL'
  if (!match) return 'B2_NOT_IN_MEDUSA'
  if (match.n !== 1) return 'C2_MULTI_MEDUSA'
  return match.registered ? 'A1_LINKED' : 'B2_GUEST_ONLY'
}

function bind(row: Candidate, matches: Map<string,AccountMatch>) {
  const { addresses, normalized, empty, cus, flags, ...product } = row
  const match = normalized ? matches.get(normalized) : undefined
  const audit_bucket = classify(row,match)
  // Keep overlapping reasons even when a higher-priority condition blocks assignment.
  const issues = new Set(flags)
  if (!cus) issues.add('no_customer_no')
  else if (!/^CUS\d+$/.test(cus)) issues.add('invalid_customer_no')
  if (empty) issues.add('missing_email')
  else if (!normalized) issues.add('bad_email')
  if (match && match.n > 1) issues.add('multi_medusa_same_email')
  const linked = audit_bucket === 'A1_LINKED'
  const hold = audit_bucket.startsWith('C') || audit_bucket === 'BAD_ORDER_NO'
  return {
    // Staging permits only five top-level fields. Public readers whitelist the six dates.
    ...product, detail_json:{...product.detail_json,stage_updates:{
      ...product.detail_json.stage_updates,classification:product.classification
    }}, flow_cus_id:cus, flow_email_normalized:flags.has('multi_email_in_field') ? null : normalized,
    linked_customer_id:linked ? match!.id : null, link_source:linked ? 'auto_email' : hold ? 'hold' : 'unlinked',
    audit_bucket, issue_flags:[...issues].sort(),
  }
}

export const newStagingId = () => 'FS_' + randomBytes(16).toString('hex').toUpperCase()
export const insertStagingRows = `INSERT INTO public.d4u_flow_order_staging AS existing
  (id,source_key,flow_product_no,flow_cus_id,flow_email_normalized,linked_customer_id,link_source,
   audit_bucket,issue_flags,order_no,title,status,preview_url,total_cents,paid_cents,detail_json,source_updated_at,crm_id)
  SELECT id,source_key,flow_product_no,flow_cus_id,flow_email_normalized,linked_customer_id,link_source,
   audit_bucket,issue_flags,order_no,title,status,preview_url,total_cents,paid_cents,detail_json,source_updated_at,
   (SELECT c.crm_id FROM public.d4u_flow_customer_staging c WHERE c.flow_cus_id=upper(btrim(p.flow_cus_id)))
  FROM jsonb_populate_recordset(NULL::public.d4u_flow_order_staging,$1::jsonb) p
  `
const upsert = insertStagingRows + `ON CONFLICT (source_key) DO UPDATE SET
    flow_cus_id=excluded.flow_cus_id,crm_id=excluded.crm_id,flow_email_normalized=excluded.flow_email_normalized,
    linked_customer_id=excluded.linked_customer_id,link_source=excluded.link_source,
    audit_bucket=excluded.audit_bucket,issue_flags=excluded.issue_flags,
    order_no=excluded.order_no,title=excluded.title,status=excluded.status,preview_url=excluded.preview_url,
    total_cents=excluded.total_cents,paid_cents=excluded.paid_cents,detail_json=excluded.detail_json,
    source_updated_at=excluded.source_updated_at,last_synced_at=now(),updated_at=now()
  WHERE existing.link_source NOT IN ('admin_manual','auto_order_no')
    AND (existing.source_updated_at IS NULL OR existing.source_updated_at <= excluded.source_updated_at)
  RETURNING id`

// Read the directory only after any ongoing CRM transfer has committed.
export const lockFlowDirectory = (db:Connection) =>
  db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('d4u-flow:customer-mirror',0))")

// Use a single pinned client. A fresh random proposed id can only be returned by an insert.
async function writeBatch(db: Connection, batch: ReturnType<typeof bind>[]) {
  const records = batch.map(row => ({...row,id:newStagingId()}))
  const proposed = new Set(records.map(r => r.id))
  await db.query('BEGIN')
  try {
    await lockFlowDirectory(db)
    const { rows } = await db.query<{id:string}>(upsert,[JSON.stringify(records)])
    await db.query(`UPDATE d4u_flow_order_staging s SET detail_json=jsonb_set(s.detail_json,'{stage_updates}',
        coalesce(s.detail_json->'stage_updates','{}')||jsonb_build_object('classification',p.classification))
      FROM jsonb_to_recordset($1::jsonb) p(source_key text,classification jsonb,source_updated_at timestamptz)
      WHERE s.source_key=p.source_key AND s.link_source IN ('admin_manual','auto_order_no')
        AND (s.source_updated_at IS NULL OR s.source_updated_at<=p.source_updated_at)
        AND s.detail_json#>'{stage_updates,classification}' IS DISTINCT FROM p.classification`,[JSON.stringify(records)])
    await db.query('COMMIT')
    const inserted = rows.filter(r => proposed.has(r.id)).length
    return { inserted, updated:rows.length - inserted, skipped:batch.length - rows.length }
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}

export async function importFlowStaging(
  db: Connection, input: AsyncIterable<FlowProduct> | Iterable<FlowProduct>, apply = false
) {
  const { rows, excluded } = await prepare(input)
  const emails = [...new Set(rows.flatMap(row => row.normalized ? [row.normalized] : []))]
  // One snapshot of all live account and guest matches. Do not drop guests before counting.
  const { rows: customers } = await db.query<AccountMatch>(`
    SELECT lower(btrim(email,$2)) AS mailbox, count(*)::int AS n, min(id) AS id,
           bool_and(has_account IS TRUE) AS registered
    FROM public.customer WHERE deleted_at IS NULL AND lower(btrim(email,$2)) = ANY($1::text[])
    GROUP BY 1`, [emails,mailboxWhitespace])
  const matches = new Map(customers.map(c => [c.mailbox,c]))
  const audit_buckets = Object.fromEntries(buckets.map(b => [b,{count:0,percent:0}]))
  const issue_flags: Record<string,number> = {}
  const summary = {
    mode:apply ? 'apply' : 'dry-run', total_input:rows.length + excluded, excluded_test:excluded,
    candidates:rows.length, inserted:0, updated:0, skipped_protected_or_stale:0, audit_buckets, issue_flags,
  }
  // Counts describe the proposed snapshot, including any protected rows skipped by the upsert.
  for (let start = 0; start < rows.length; start += 500) {
    const batch = rows.slice(start,start+500).map(row => bind(row,matches))
    for (const row of batch) {
      audit_buckets[row.audit_bucket].count++
      for (const flag of row.issue_flags) issue_flags[flag] = (issue_flags[flag] ?? 0) + 1
    }
    if (apply) {
      const result = await writeBatch(db,batch)
      summary.inserted += result.inserted
      summary.updated += result.updated
      summary.skipped_protected_or_stale += result.skipped
    }
  }
  for (const bin of Object.values(audit_buckets)) bin.percent = Number((100 * bin.count / (rows.length || 1)).toFixed(2))
  return summary
}
