import { generateEntityId } from '@medusajs/framework/utils'
import { attachFlowOrders } from './flow-order-owners'
import { emailLocalPart } from './customer-name'
import { insertSilentCustomers, lockAccountOwners, silentOwner } from './silent-accounts'
import { randomBytes, randomUUID } from 'node:crypto'
import type { Connection } from '../customization/store'
import { accountEmail, type AdminCustomerIdentity, type AdminCustomerIdentityAddRequest,
  type AdminCustomerIdentityResponse, type AdminCustomerMergeRequest, type AdminCustomerMergeResponse,
  type AdminCustomerProfileMutationResponse, type AdminCustomerProfileCreateRequest, type AdminCustomerProfileUpdateRequest,
  type AdminCustomerMergePreviewRequest, type AdminCustomerMergePreviewResponse, type AdminCustomerProfileSummary } from '../../shared/contracts'
import type { AccountWork } from './database'
import { hasCustomerMaster, resolveRootCustomer } from './customer-root'
import { mailboxWhitespace } from './flow-customer-candidates'
import { AccountError } from './errors'
import { revokeCustomer } from './sessions'

export { resolveRootCustomer } from './customer-root'

export const websiteCusIssuanceEnabled = () => process.env.WEBSITE_CUS_ISSUANCE_ENABLED==='true'

const sequence = 'public.d4u_customer_no_seq'
const sequenceLock = "hashtextextended('d4u:customer-no',0)"
const cid = () => 'CID_' + randomBytes(16).toString('hex').toUpperCase()
function conflict(code: string): never { throw new AccountError(409,code) }
function missing(): never { throw new AccountError(404,'CUSTOMER_NOT_FOUND') }

// setval is not transactional. Exclude nextval until the high water mark has
// been read under the lock. The unused sequence represents zero, not one.
export async function syncCustomerNoSequence(db: Connection) {
  const { rows: [row] } = await db.query(`WITH guard AS MATERIALIZED (
      SELECT pg_advisory_xact_lock(${sequenceLock})
    ), high AS MATERIALIZED (
      SELECT coalesce(pg_sequence_last_value('${sequence}'),0) AS current_no,
        (SELECT max(substring(no from 4)::bigint) FROM (
          SELECT customer_no AS no FROM public.d4u_customer_profile
          UNION ALL SELECT flow_cus_id FROM public.d4u_flow_customer_staging
        ) numbers WHERE no ~ '^CUS[0-9]+$') AS historical FROM guard
    ) SELECT CASE WHEN historical>current_no THEN setval('${sequence}',historical,true)
      ELSE current_no END AS last_no FROM high`)
  return String(row.last_no)
}

export async function allocateNextCustomerNo(db: Connection) {
  if (!websiteCusIssuanceEnabled()) conflict('CUS_ISSUANCE_MANAGED_BY_FLOW')
  // A login can precede the CLI after deployment. Bootstrap from both tables.
  if (!(await db.query(`SELECT is_called FROM ${sequence}`)).rows[0].is_called)
    await syncCustomerNoSequence(db)
  for (;;) {
    const { rows: [row] } = await db.query(`SELECT nextval('${sequence}')::text AS n
      FROM pg_advisory_xact_lock_shared(${sequenceLock})`)
    const no = 'CUS' + row.n.padStart(4,'0')
    if (!(await db.query(`SELECT 1 FROM public.d4u_customer_profile WHERE customer_no=$1
      UNION ALL SELECT 1 FROM public.d4u_flow_customer_staging WHERE flow_cus_id=$1`,[no])).rows.length)
      return no
  }
}

async function lockAccount(db: Connection, key: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['d4u-account:'+key])
}

async function owners(db: Connection, email: string) {
  return (await db.query<{id:string,has_account:boolean}>(`SELECT id,has_account FROM public.customer
    WHERE deleted_at IS NULL AND lower(btrim(email,$2))=$1 ORDER BY id`,[email,mailboxWhitespace])).rows
}

type WebsiteCustomer = { email:string, medusa_customer_id:string, verified?:boolean, display_name?:string|null }

// Called inside the same transaction as session issuance. A negative decision
// prevents order authorization, without locking the user out of unrelated data.
export async function ensureWebsiteCustomerProfile(db: Connection, input: WebsiteCustomer) {
  if (!await hasCustomerMaster(db)) return null
  const email = accountEmail(input.email), id = input.medusa_customer_id
  // The login path holds the customer lock already. Other callers (backfill)
  // take the same lock before checking for an existing attachment.
  await lockAccount(db,'customer:'+id)
  const native = await owners(db,email)
  if (native.length!==1 || native[0].id!==id || !native[0].has_account) return null
  const { rows } = await db.query<AdminCustomerIdentity>(`SELECT * FROM public.d4u_customer_identity
    WHERE email_normalized=$1 OR medusa_customer_id=$2`,[email,id])
  if (rows.length) {
    const identity = rows.find(i => i.status==='active' && i.email_normalized===email)
    if (!identity || rows.some(i => i.medusa_customer_id===id && i.id!==identity.id &&
        (i.status!=='revoked' || i.email_normalized!==email))) return null
    const root = await resolveRootCustomer(db,{email,medusa_customer_id:id})
    if (!root || (await db.query(`SELECT 1 FROM public.d4u_customer_profile
      WHERE primary_medusa_customer_id=$1 AND NOT customer_no=ANY($2) LIMIT 1`,[id,root.all_customer_nos])).rows.length)
      return null
    const missingPrimary=!identity.is_primary && !(await db.query(`SELECT 1 FROM public.d4u_customer_identity
      WHERE customer_no=$1 AND status='active' AND is_primary`,[identity.customer_no])).rows.length
    if (!identity.medusa_customer_id || (input.verified && !identity.verified_at) || missingPrimary) {
      const {rows:[linked]}=await db.query(`UPDATE public.d4u_customer_identity i SET medusa_customer_id=$2,
        is_primary=is_primary OR NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity other
          WHERE other.customer_no=i.customer_no AND other.is_primary AND other.status='active'),
        verified_at=CASE WHEN $3 THEN coalesce(verified_at,now()) ELSE verified_at END,updated_at=now()
        WHERE id=$1 AND status='active' AND (medusa_customer_id IS NULL OR medusa_customer_id=$2)
        RETURNING is_primary`,
        [identity.id,id,!!input.verified])
      if (!linked) return null
      if (linked.is_primary && identity.customer_no===root.root_customer_no)
        await db.query(`UPDATE public.d4u_customer_profile SET primary_medusa_customer_id=$2,
          updated_at=now(),version=version+1 WHERE customer_no=$1 AND primary_medusa_customer_id IS DISTINCT FROM $2`,
          [root.root_customer_no,id])
    }
    return root.root_customer_no
  }
  if (!websiteCusIssuanceEnabled()) return null
  // Never split out an owner or override a denial while the legacy batch is pending.
  if ((await db.query(`SELECT 1 FROM public.d4u_flow_customer_email
    WHERE email_normalized=$1 OR linked_customer_id=$2
    UNION ALL SELECT 1 FROM public.d4u_flow_order_staging
    WHERE flow_email_normalized=$1 AND audit_bucket='C1_MULTI_CUS' LIMIT 1`,[email,id])).rows.length) return null
  const no = await allocateNextCustomerNo(db)
  await db.query(`INSERT INTO public.d4u_customer_profile(customer_no,primary_medusa_customer_id,display_name)
    VALUES($1,$2,$3)`,[no,id,input.display_name?.trim() || emailLocalPart(email)])
  await db.query(`INSERT INTO public.d4u_customer_identity
    (id,customer_no,email_normalized,medusa_customer_id,is_primary,verified_at)
    VALUES($1,$2,$3,$4,true,CASE WHEN $5 THEN now() END)`,[cid(),no,email,id,!!input.verified])
  return no
}

type Profile = Omit<AdminCustomerProfileSummary,'primary_email'|'order_count'|'preview_medusa_customer_id'>
type Snapshot = { profiles:Profile[], identities:AdminCustomerIdentity[] }

async function snapshot(db:Connection, numbers:string[],lock=true): Promise<Snapshot> {
  const profiles = (await db.query<Profile>(`SELECT * FROM public.d4u_customer_profile
    WHERE customer_no=ANY($1) ORDER BY customer_no ${lock?'FOR UPDATE':''}`,[numbers])).rows
  const identities = (await db.query<AdminCustomerIdentity>(`SELECT * FROM public.d4u_customer_identity
    WHERE customer_no=ANY($1) ORDER BY customer_no,id ${lock?'FOR UPDATE':''}`,[numbers])).rows
  return { profiles,identities }
}

// Session rotation takes customer locks first. Discover all participants and
// take those same locks before locking profiles, then recheck the membership.
async function affected(db:Connection,numbers:string[],extra?:string) {
  const { rows } = await db.query<{id:string}>(`SELECT medusa_customer_id AS id FROM public.d4u_customer_identity
    WHERE customer_no=ANY($1) AND medusa_customer_id IS NOT NULL
    UNION SELECT primary_medusa_customer_id FROM public.d4u_customer_profile
      WHERE customer_no=ANY($1) AND primary_medusa_customer_id IS NOT NULL
    UNION SELECT c.id FROM public.customer c JOIN public.d4u_customer_identity i
      ON lower(btrim(c.email,$2))=i.email_normalized
      WHERE i.customer_no=ANY($1) AND c.deleted_at IS NULL AND c.has_account
    UNION SELECT $3::text WHERE $3 IS NOT NULL ORDER BY id`,[numbers,mailboxWhitespace,extra ?? null])
  return rows.map(row=>row.id)
}

async function locked(db:Connection,numbers:string[],extra?:string) {
  const ids = await affected(db,numbers,extra)
  for (const id of ids) await lockAccount(db,'customer:'+id)
  const before = await snapshot(db,numbers)
  if ((await affected(db,numbers,extra)).some(id=>!ids.includes(id))) conflict('CUSTOMER_VERSION_CONFLICT')
  return {before,ids}
}

function active(state:Snapshot,no:string,version:number) {
  const profile = state.profiles.find(p=>p.customer_no===no) ?? missing()
  if (profile.status!=='active') conflict('CUSTOMER_NOT_ACTIVE')
  if (profile.version!==version) conflict('CUSTOMER_VERSION_CONFLICT')
  return profile
}

async function promote(db:Connection,no:string,preferred?:string) {
  await db.query(`UPDATE public.d4u_customer_identity SET is_primary=true,updated_at=now()
    WHERE id=(SELECT id FROM public.d4u_customer_identity WHERE customer_no=$1 AND status='active'
      ORDER BY is_primary DESC,(id=$2) DESC,created_at,id LIMIT 1) AND NOT is_primary`,[no,preferred ?? null])
  await db.query(`UPDATE public.d4u_customer_profile SET version=version+1,updated_at=now(),
    primary_medusa_customer_id=(SELECT medusa_customer_id FROM public.d4u_customer_identity
      WHERE customer_no=$1 AND status='active' AND medusa_customer_id IS NOT NULL
      ORDER BY is_primary DESC,created_at,id LIMIT 1) WHERE customer_no=$1`,[no])
}

async function write<T>(work:AccountWork,fn:(db:Connection)=>Promise<T>) {
  try {
    return await work.transaction(async db=>{
      // Do not move a source between the CLI's node and identity batches.
      // This gate runs before account locks and does not affect sign-in.
      await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('d4u:customer-backfill',0))")
      return fn(db)
    })
  }
  catch (error) {
    if ((error as {code?:string}).code==='23505') conflict('CUSTOMER_IDENTITY_CONFLICT')
    throw error
  }
}

export async function createCustomerProfile(work:AccountWork,input:AdminCustomerProfileCreateRequest,actor_id:string):Promise<AdminCustomerProfileMutationResponse> {
  if (!websiteCusIssuanceEnabled()) conflict('CUS_ISSUANCE_MANAGED_BY_FLOW')
  return write(work,async db=>{
    const customer_no = await allocateNextCustomerNo(db)
    await db.query(`INSERT INTO public.d4u_customer_profile(customer_no,display_name,phone,contact_channel,source)
      VALUES($1,$2,$3,$4,'admin_manual')`,[customer_no,input.display_name,input.phone,input.contact_channel])
    const bound = input.email && await bindIdentity(db,{customer_no,actor_id,email:input.email,version:1})
    return {customer_no,version:bound ? bound.version : 1}
  })
}

export async function updateCustomerProfile(work:AccountWork,no:string,input:AdminCustomerProfileUpdateRequest):Promise<AdminCustomerProfileMutationResponse> {
  return write(work,async db=>{
    const {before} = await locked(db,[no])
    const current = active(before,no,input.version)
    const { display_name=current.display_name,phone=current.phone,contact_channel=current.contact_channel } = input
    await db.query(`UPDATE public.d4u_customer_profile SET display_name=$2,phone=$3,contact_channel=$4,
      updated_at=now(),version=version+1 WHERE customer_no=$1`,[no,display_name,phone,contact_channel])
    return {customer_no:no,version:current.version+1}
  })
}

type BindIdentity = AdminCustomerIdentityAddRequest & {customer_no:string,actor_id:string}
export async function addCustomerIdentity(work:AccountWork,input:BindIdentity) {
  return write(work,db=>bindIdentity(db,input))
}

async function bindIdentity(db:Connection,input:BindIdentity):Promise<AdminCustomerIdentityResponse> {
  const email = accountEmail(input.email), no = input.customer_no
  if (email.includes('/')) throw new AccountError(400,'INVALID_CUSTOMER_REQUEST')
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('d4u-flow:customer-mirror',0))")
  await lockAccount(db,'email:'+email)
  const native = await owners(db,email)
  if (native.length>1) conflict('CUSTOMER_IDENTITY_CONFLICT')
  const existing = native[0]?.id
  const {before} = await locked(db,[no],existing)
  const profile = active(before,no,input.version)
  const owner = silentOwner(await lockAccountOwners(db,[email],[],true),email)
  if (owner.status==='conflict' || (owner.status==='ok' && (owner.member?.id!==existing ||
      (owner.member?.prior_cus && owner.member.prior_cus!==no)))) conflict('CUSTOMER_IDENTITY_CONFLICT')
  const { rows } = await db.query(`SELECT 1 FROM public.d4u_customer_identity
    WHERE email_normalized=$1 OR medusa_customer_id=$2
    UNION ALL SELECT 1 FROM public.d4u_customer_profile WHERE primary_medusa_customer_id=$2 AND customer_no<>$3
    UNION ALL SELECT 1 FROM public.d4u_flow_customer_email
    WHERE email_normalized=$1 OR linked_customer_id=$2
    UNION ALL SELECT 1 FROM public.d4u_flow_order_staging
    WHERE flow_email_normalized=$1 AND (audit_bucket='C1_MULTI_CUS' OR flow_cus_id<>$3)
    LIMIT 1`,[email,existing ?? null,no])
  if (rows.length) conflict('CUSTOMER_IDENTITY_CONFLICT')
  const id = owner.status==='guest' ? null : existing ?? generateEntityId(undefined,'cus')
  if (id && !existing)
    await insertSilentCustomers(db,[{id,email,cus:no,source:'admin_manual'}],randomUUID(),'customer-master-v1')
  if (!before.identities.some(i=>i.status==='active'))
    await db.query('UPDATE public.d4u_customer_profile SET display_name=$2 WHERE customer_no=$1',[no,emailLocalPart(email)])
  if (input.is_primary) await db.query(`UPDATE public.d4u_customer_identity SET is_primary=false,updated_at=now()
    WHERE customer_no=$1 AND status='active' AND is_primary`,[no])
  const primary = input.is_primary || !before.identities.some(i=>i.status==='active' && i.is_primary)
  const { rows:[identity] } = await db.query<AdminCustomerIdentity>(`INSERT INTO public.d4u_customer_identity
    (id,customer_no,email_normalized,medusa_customer_id,is_primary,source,source_id)
    VALUES($1,$2,$3,$4,$5,'admin_manual',$6) RETURNING *`,[cid(),no,email,id,primary,input.actor_id])
  await promote(db,no)
  if (id && existing) await revokeCustomer(db,id,'customer_identity_added')
  return {identity,version:profile.version+1}
}

export async function revokeCustomerIdentity(work:AccountWork,input:{customer_no:string,id:string,version:number}):
  Promise<AdminCustomerIdentityResponse> {
  const no = input.customer_no
  return write(work,async db=>{
    const {before} = await locked(db,[no])
    const profile = active(before,no,input.version)
    const old = before.identities.find(i=>i.id===input.id) ?? missing()
    if (old.status==='revoked') conflict('IDENTITY_ALREADY_REVOKED')
    const { rows:[identity] } = await db.query<AdminCustomerIdentity>(`UPDATE public.d4u_customer_identity
      SET is_primary=false,status='revoked',updated_at=now() WHERE id=$1 RETURNING *`,[input.id])
    await promote(db,no)
    const ids = new Set((await owners(db,old.email_normalized)).map(c=>c.id))
    if (old.medusa_customer_id) ids.add(old.medusa_customer_id)
    for (const id of ids) await revokeCustomer(db,id,'customer_identity_revoked')
    return {identity,version:profile.version+1}
  })
}

type Merge = AdminCustomerMergeRequest & {actor_id:string}

async function moveIdentity(db:Connection,source:AdminCustomerIdentity,target:string,existing?:AdminCustomerIdentity) {
  if (!existing) {
    await db.query(`UPDATE public.d4u_customer_identity SET customer_no=$2,is_primary=false,updated_at=now()
      WHERE id=$1`,[source.id,target])
    return
  }
  // Retain the target row, never relax a negative decision, and never attach
  // an unrelated native ID to an active email. Both originals are in the log.
  const priority = ['pending','active','hold','conflict','revoked']
  const winner = priority.indexOf(source.status)>priority.indexOf(existing.status) ? source : existing
  await db.query('DELETE FROM public.d4u_customer_identity WHERE id=$1',[source.id])
  await db.query(`UPDATE public.d4u_customer_identity SET status=$2,is_primary=is_primary AND status='active' AND $2='active',
    medusa_customer_id=coalesce(medusa_customer_id,$3),verified_at=coalesce(verified_at,$4),
    updated_at=now() WHERE id=$1`,[existing.id,winner.status,source.medusa_customer_id,source.verified_at])
}

function mergePlan(before:Snapshot,input:AdminCustomerMergePreviewRequest) {
  const {from_customer_no:from,to_customer_no:to} = input
  if (from===to) conflict('CUSTOMER_SELF_MERGE')
  const source = active(before,from,input.from_version), target = active(before,to,input.to_version)
  if (source.crm_id && target.crm_id && source.crm_id!==target.crm_id) conflict('CRM_ID_CONFLICT')
  const moving = before.identities.filter(i=>i.customer_no===from && ['active','pending','hold'].includes(i.status))
  for (const identity of moving) {
    const other = before.identities.find(i=>i.customer_no===to && i.email_normalized===identity.email_normalized)
    if (identity.medusa_customer_id && other?.medusa_customer_id && identity.medusa_customer_id!==other.medusa_customer_id)
      conflict('CUSTOMER_IDENTITY_CONFLICT')
  }
  return {source,target,moving}
}

export async function previewCustomerMerge(work:AccountWork,input:AdminCustomerMergePreviewRequest):
  Promise<AdminCustomerMergePreviewResponse> {
  return work.transaction(async db=>{
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const numbers = [input.from_customer_no,input.to_customer_no]
    const {moving} = mergePlan(await snapshot(db,numbers,false),input)
    return {...input,moved_identities_count:moving.length,affected_accounts_count:(await affected(db,numbers)).length}
  })
}

export async function mergeCustomerProfiles(work:AccountWork,input:Merge): Promise<AdminCustomerMergeResponse> {
  const {from_customer_no:from,to_customer_no:to,request_id,actor_id,reason,evidence_ref} = input
  if (from===to) conflict('CUSTOMER_SELF_MERGE')
  if (!request_id?.trim() || !actor_id?.trim() || !reason?.trim()) throw new AccountError(400,'INVALID_MERGE')
  return write(work,async db=>{
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['d4u:merge:'+request_id])
    const {rows:[log]} = await db.query(`SELECT * FROM public.d4u_customer_merge_log WHERE request_id=$1`,[request_id])
    if (log) {
      const prior = log.before_json as Snapshot
      if (log.actor_id!==actor_id || log.from_customer_no!==from || log.to_customer_no!==to ||
        log.reason!==reason || log.evidence_ref!==(evidence_ref ?? null) ||
        prior.profiles.find(p=>p.customer_no===from)?.version!==input.from_version ||
        prior.profiles.find(p=>p.customer_no===to)?.version!==input.to_version)
        conflict('MERGE_REQUEST_CONFLICT')
      return log.after_json.result
    }
    const numbers = [from,to].sort()
    const {before,ids} = await locked(db,numbers)
    const {source,target,moving} = mergePlan(before,input)
    for (const identity of moving) {
      const existing = before.identities.find(i=>i.customer_no===to && i.email_normalized===identity.email_normalized)
      await moveIdentity(db,identity,to,existing)
    }
    await db.query(`UPDATE public.d4u_customer_profile SET status='merged',merged_into_customer_no=$2,
      primary_medusa_customer_id=NULL,crm_id=NULL,version=version+1,updated_at=now() WHERE customer_no=$1`,[from,to])
    await db.query('UPDATE public.d4u_customer_profile SET crm_id=$2 WHERE customer_no=$1',[to,target.crm_id || source.crm_id])
    await promote(db,to,moving.find(i=>i.status==='active' && i.is_primary)?.id)
    await attachFlowOrders(db,[to])
    for (const id of ids) await revokeCustomer(db,id,'customer_merged')
    const result:AdminCustomerMergeResponse = {
      merge_id:randomUUID(),request_id,from_customer_no:from,to_customer_no:to,
      from_version:source.version+1,to_version:target.version+1,moved_identities_count:moving.length,
    }
    const after = await snapshot(db,numbers)
    await db.query(`INSERT INTO public.d4u_customer_merge_log
      (id,request_id,from_customer_no,to_customer_no,actor_id,reason,evidence_ref,moved_identities_count,before_json,after_json)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [result.merge_id,request_id,from,to,actor_id,reason,evidence_ref ?? null,moving.length,before,{...after,result}])
    return result
  })
}
