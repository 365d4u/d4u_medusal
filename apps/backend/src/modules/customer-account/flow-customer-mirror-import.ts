import { randomUUID } from 'node:crypto'
import { generateEntityId } from '@medusajs/framework/utils'
import type { Connection } from '../customization/store'
import { mailboxWhitespace } from './flow-customer-candidates'
import { attachImportedAccounts, blockedImportEmails } from './flow-customer-import'
import { insertSilentCustomers, lockAccountOwners, silentOwner, type SilentCustomer } from './silent-accounts'
import { planMirror, validateMirror, type FlowCustomerProfile, type MirrorEmail } from './flow-customer-mirror'
import { activeGrant, directGrant, validFlowOrder } from './flow-products-read'

type Options = {apply?:boolean, revokeMissing?:boolean, ensureAccounts?:boolean}
type Plan = ReturnType<typeof planMirror>
const size = 500

async function transaction<T>(db:Connection, run:()=>Promise<T>) {
  await db.query('BEGIN ISOLATION LEVEL READ COMMITTED')
  try {
    await db.query("SET LOCAL lock_timeout = '3s'")
    const result = await run()
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}

// Count pieces reachable by at least one unique registered mailbox, not
// mailbox/order pairs. The denominator excludes test and invalid orders.
async function coverage(db:Connection) {
  const {rows:[row]} = await db.query<{total:number, visible:number}>(`
    WITH members AS MATERIALIZED (
      SELECT lower(btrim(email,$1)) AS email, min(id) AS id FROM public.customer
      WHERE deleted_at IS NULL GROUP BY 1 HAVING count(*)=1 AND bool_and(has_account)
    ), grants AS MATERIALIZED (
      SELECT e.crm_id,e.flow_cus_id FROM public.d4u_flow_customer_email e
      WHERE ${activeGrant} AND e.email_normalized IN (SELECT email FROM members)
    ), visible AS (
      SELECT s.id FROM public.d4u_flow_order_staging s JOIN members m ON s.linked_customer_id=m.id
        WHERE ${directGrant} AND (s.link_source<>'auto_email' OR s.flow_email_normalized=m.email)
      UNION SELECT id FROM public.d4u_flow_order_staging WHERE crm_id IN (SELECT crm_id FROM grants WHERE crm_id IS NOT NULL)
      UNION SELECT id FROM public.d4u_flow_order_staging WHERE flow_cus_id IN (SELECT flow_cus_id FROM grants WHERE crm_id IS NULL)
    )
    SELECT count(*)::int AS total,count(v.id)::int AS visible FROM public.d4u_flow_order_staging s
    LEFT JOIN visible v USING(id) WHERE ${validFlowOrder}`,[mailboxWhitespace])
  return {...row,percent:Number((100*row.visible/(row.total || 1)).toFixed(2))}
}

const upsertCustomers = `INSERT INTO public.d4u_flow_customer_staging AS old
  (flow_cus_id,crm_id,display_name,phone,contact_channel,raw_email,merged_into_cus_id,email_count,
    audit_status,source_updated_at,last_synced_at)
  SELECT flow_cus_id,crm_id,display_name,phone,contact_channel,raw_email,merged_into_cus_id,email_count,
    audit_status,source_updated_at,$2
  FROM jsonb_populate_recordset(NULL::public.d4u_flow_customer_staging,$1)
  ON CONFLICT (flow_cus_id) DO UPDATE SET
    crm_id=excluded.crm_id,display_name=excluded.display_name,phone=excluded.phone,
    contact_channel=excluded.contact_channel,raw_email=excluded.raw_email,merged_into_cus_id=excluded.merged_into_cus_id,
    email_count=excluded.email_count,audit_status=excluded.audit_status,source_updated_at=excluded.source_updated_at,
    last_synced_at=excluded.last_synced_at,updated_at=now()
  WHERE old.last_synced_at < excluded.last_synced_at
  RETURNING xmax=0 AS inserted`

const upsertEmails = `INSERT INTO public.d4u_flow_customer_email AS old
  (id,flow_cus_id,crm_id,email_normalized,email_status,is_primary,snapshot_at)
  SELECT id,flow_cus_id,crm_id,email_normalized,email_status,is_primary,$2
  FROM jsonb_populate_recordset(NULL::public.d4u_flow_customer_email,$1)
  ON CONFLICT (flow_cus_id,email_normalized) DO UPDATE SET
    crm_id=excluded.crm_id,email_status=excluded.email_status,is_primary=excluded.is_primary,
    linked_customer_id=CASE WHEN excluded.email_status='active' THEN old.linked_customer_id END,
    snapshot_at=excluded.snapshot_at,updated_at=now()
  WHERE old.source='flow_sync' AND old.snapshot_at <= excluded.snapshot_at AND
    (old.snapshot_at,old.crm_id,old.email_status,old.is_primary) IS DISTINCT FROM
    (excluded.snapshot_at,excluded.crm_id,excluded.email_status,excluded.is_primary)
  RETURNING xmax=0 AS inserted`

// The partial unique CRM index is immediate. Detach moving keys before
// inserting their new owners (including swaps across two different batches).
// Detach orders in the same transaction so a recycled key cannot expose them.
async function detachMovingKeys(db:Connection,plan:Plan,revokeMissing:boolean) {
  const incoming = new Map(plan.customers.filter(c => c.crm_id).map(c => [c.crm_id,c.flow_cus_id]))
  const {rows} = await db.query<{flow_cus_id:string,crm_id:string}>(`SELECT flow_cus_id,crm_id
    FROM public.d4u_flow_customer_staging WHERE crm_id=ANY($1::text[])`,[[...incoming.keys()]])
  const moving = rows.filter(c => incoming.get(c.crm_id)!==c.flow_cus_id).map(c => c.flow_cus_id)
  const owners = new Set(plan.customers.map(c => c.flow_cus_id))
  if (!revokeMissing && moving.some(id => !owners.has(id))) throw new Error('Incomplete CRM transfer')
  for (let start=0;start<moving.length;start+=size) {
    const batch = moving.slice(start,start+size)
    await transaction(db,async () => {
      await db.query('UPDATE public.d4u_flow_customer_staging SET crm_id=NULL WHERE flow_cus_id=ANY($1)',[batch])
      await db.query(`UPDATE public.d4u_flow_order_staging SET crm_id=NULL,updated_at=now()
        WHERE upper(btrim(flow_cus_id))=ANY($1) AND crm_id IS NOT NULL`,[batch])
    })
  }
}

async function applyDirectory(db:Connection,plan:Plan,snapshot:string,revokeMissing:boolean) {
  await detachMovingKeys(db,plan,revokeMissing)
  const customers = new Map(plan.customers.map(c => [c.flow_cus_id,c]))
  const groups = new Map<string,MirrorEmail[]>()
  for (const e of plan.emails) {
    if (e.source !== 'flow_sync') continue
    const group = groups.get(e.flow_cus_id) ?? []
    group.push(e)
    groups.set(e.flow_cus_id,group)
  }
  const ids = [...new Set([...customers.keys(),...groups.keys()])]
  let inserted = 0, updated = 0, orders_backfilled = 0
  for (let start=0;start<ids.length;start+=size) {
    const batch = ids.slice(start,start+size)
    await transaction(db,async () => {
      const profiles = batch.flatMap(id => customers.get(id) ?? [])
      const emails = batch.flatMap(id => groups.get(id) ?? [])
      for (const [sql,rows] of [[upsertCustomers,profiles],[upsertEmails,emails]] as const) {
        if (!rows.length) continue
        const result = await db.query<{inserted:boolean}>(sql,[JSON.stringify(rows),snapshot])
        for (const row of result.rows) row.inserted ? inserted++ : updated++
      }
      const result = await db.query(`UPDATE public.d4u_flow_order_staging s
        SET crm_id=c.crm_id,updated_at=now() FROM public.d4u_flow_customer_staging c
        WHERE c.flow_cus_id=ANY($1::text[]) AND upper(btrim(s.flow_cus_id))=c.flow_cus_id
          AND s.crm_id IS DISTINCT FROM c.crm_id RETURNING 1`,[batch])
      orders_backfilled += result.rows.length
    })
  }
  return {inserted,updated,orders_backfilled}
}

async function ensureCustomers(db:Connection,emails:MirrorEmail[],apply:boolean) {
  const batchId = randomUUID()
  const summary = {planned_accounts:0,accounts_created:0,accounts_linked:0,skipped_guest:0,blocked_conflict:0}
  const active = emails.filter(e => e.email_status==='active' && e.source==='flow_sync')
    .sort((a,b) => a.email_normalized<b.email_normalized ? -1 : 1)
  for (let start=0;start<active.length;start+=size) {
    const batch = active.slice(start,start+size)
    const run = async () => {
      const addresses = batch.map(e => e.email_normalized)
      const state = await lockAccountOwners(db,addresses,[],apply)
      const blocked = await blockedImportEmails(db,batch,state.owners)
      const create:SilentCustomer[] = []
      const links:{id:string,customer_id:string,email:string,cus:string}[] = []
      for (const {id,flow_cus_id:cus,email_normalized:email} of batch) {
        const owner = silentOwner(state,email)
        if (blocked.has(email) || owner.status==='conflict' ||
            (owner.status==='ok' && owner.member?.prior_cus && owner.member.prior_cus!==cus)) {
          summary.blocked_conflict++
          continue
        }
        if (owner.status==='guest') { summary.skipped_guest++; continue }
        const {member} = owner
        const customer_id = member?.id ?? generateEntityId(undefined,'cus')
        if (!member) create.push({id:customer_id,cus,email})
        links.push({id,customer_id,email,cus})
      }
      summary.planned_accounts += create.length
      if (!apply) return
      await insertSilentCustomers(db,create,batchId,'flow-multi-email-v1')
      // Guest writers outside the advisory lock may have raced this transaction.
      const duplicates = await db.query(`SELECT 1 FROM public.customer WHERE deleted_at IS NULL
        AND lower(btrim(email,$1))=ANY($2::text[]) GROUP BY lower(btrim(email,$1)) HAVING count(*)>1 LIMIT 1`,
      [mailboxWhitespace,links.map(row => row.email)])
      if (duplicates.rows.length) throw new Error('Concurrent account conflict')
      const result = await db.query(`UPDATE public.d4u_flow_customer_email e SET linked_customer_id=l.customer_id,
        updated_at=now() FROM jsonb_to_recordset($1) l(id text,customer_id text)
        WHERE e.id=l.id AND e.source='flow_sync' AND e.email_status='active'
          AND e.linked_customer_id IS DISTINCT FROM l.customer_id RETURNING 1`,[JSON.stringify(links)])
      await attachImportedAccounts(db,links)
      summary.accounts_created += create.length
      summary.accounts_linked += result.rows.length
    }
    if (apply) await transaction(db,run)
    else await run()
  }
  return summary
}

// Full-directory collision detection always precedes the first batch. A pinned
// session lock spans commits, including the second pass for accounts.
export async function importCustomerMirror(db:Connection,input:FlowCustomerProfile[],options:Options={}) {
  const profiles = validateMirror(input)
  const snapshot = profiles[0].snapshot_at
  const apply = options.apply===true
  const lock = "hashtextextended('d4u-flow:customer-mirror',0)"
  const {rows:[state]} = await db.query(`SELECT pg_try_advisory_lock(${lock}) AS acquired`)
  if (!state.acquired) throw new Error('Customer mirror import already running')
  try {
    const {rows:[check]} = await db.query(`SELECT EXISTS (
      SELECT 1 FROM public.d4u_flow_customer_staging WHERE last_synced_at>$1
      UNION ALL SELECT 1 FROM public.d4u_flow_customer_email WHERE source='flow_sync' AND snapshot_at>$1
    ) AS stale`,[snapshot])
    const {rows:existing} = await db.query<MirrorEmail>(`SELECT id,flow_cus_id,crm_id,email_normalized,
      email_status,is_primary,source FROM public.d4u_flow_customer_email`)
    const plan = check.stale ? {customers:[],emails:existing} : planMirror(profiles,existing,options.revokeMissing===true)
    const email_status = {active:0,conflict_multi_cus:0,hold_overflow:0,revoked:0}
    for (const e of plan.emails) email_status[e.email_status]++
    const before = await coverage(db)
    const result = apply && !check.stale ? await applyDirectory(db,plan,snapshot,options.revokeMissing===true)
      : {inserted:0,updated:0,orders_backfilled:0}
    const accounts = await ensureCustomers(db,options.ensureAccounts!==false && !check.stale ? plan.emails : [],apply)
    return {mode:apply ? 'apply' : 'dry-run',stale:check.stale,customers:profiles.length,
      with_crm_id:profiles.filter(p => p.crm_id).length,email_status,...result,...accounts,
      before,after:apply ? await coverage(db) : before}
  } finally { await db.query(`SELECT pg_advisory_unlock(${lock})`) }
}
