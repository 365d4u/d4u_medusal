import { denyTransition, isCustomOrderAdminMutationsEnabled } from './flow-transition-guards'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import type { Connection } from '../modules/customization/store'
import { accountDatabase } from '../modules/customer-account/database'
import { AccountError } from '../modules/customer-account/errors'
import { createCustomerProfile, updateCustomerProfile, previewCustomerMerge,
  addCustomerIdentity, mergeCustomerProfiles, resolveRootCustomer, revokeCustomerIdentity } from '../modules/customer-account/customer-master'
import { resolveCustomerProfileOrderNos } from '../modules/customer-account/customer-root'
import { staffIam } from '../modules/staff-iam/http'
import { pool } from '../modules/staff-iam/store'
import { AccountInputError, type AdminCustomerIdentity, type AdminCustomerMergeLog,
  type AdminCustomerProfileSummary, type AdminCustomerProfileListResponse, type AdminCustomerProfileDetailResponse } from '../shared/contracts'
import { allowsStaffRequest, type StaffGrant } from './staff-access'

function invalid():never { throw new AccountError(400,'INVALID_CUSTOMER_REQUEST') }

function field(value:unknown,max=128) {
  if (typeof value!=='string' || !value.trim() || value.length>max || /[\x00-\x1f\x7f]/.test(value)) invalid()
  return value.trim()
}
function version(value:unknown) {
  if (typeof value!=='number' || !Number.isSafeInteger(value) || value<1) invalid()
  return value
}
function integer(value:unknown,fallback:number) {
  if (value===undefined) return fallback
  if (typeof value!=='string' || !/^\d+$/.test(value) || Number(value)>2147483647) invalid()
  return Number(value)
}
function fields(input:unknown,allowed:string[]) {
  if (!input || typeof input!=='object' || Array.isArray(input) ||
    Object.keys(input).some(key=>!allowed.includes(key))) invalid()
  return input as Record<string,unknown>
}

const summary = `SELECT p.*,i.email_normalized AS primary_email,
  CASE WHEN p.status='active' THEN coalesce(
    p.primary_medusa_customer_id,
    (SELECT i2.medusa_customer_id FROM public.d4u_customer_identity i2
      WHERE i2.customer_no=p.customer_no AND i2.status='active' AND i2.medusa_customer_id IS NOT NULL
      ORDER BY i2.is_primary DESC,i2.created_at,i2.id LIMIT 1)
  ) END AS preview_medusa_customer_id
  FROM public.d4u_customer_profile p
  LEFT JOIN public.d4u_customer_identity i ON i.customer_no=p.customer_no AND i.status='active' AND i.is_primary`

function canReadUnifiedOrders(grant:StaffGrant): boolean {
  return grant.enabled===true && (grant.super_admin===true ||
    grant.pages.some(page=>page==='orders'||page==='custom-orders'))
}

async function hasUnifiedOrderTable(db:Connection): Promise<boolean> {
  const {rows:[row]} = await db.query<{ready:boolean}>("SELECT to_regclass('public.d4u_order') IS NOT NULL AS ready")
  return row?.ready===true
}

export async function listCustomerProfiles(
  db:Connection,query:unknown,grant:StaffGrant
):Promise<AdminCustomerProfileListResponse> {
  const input = fields(query,['q','status','limit','offset'])
  const limit = integer(input.limit,20), offset = integer(input.offset,0)
  const status = input.status===undefined ? null : field(input.status)
  if (!limit || limit>100 || (status && !['active','hold','merged'].includes(status))) invalid()
  const term = input.q===undefined || input.q==='' ? null : field(input.q,254)
  const pattern = term && '%'+term.replace(/[!%_]/g,'!$&')+'%'
  const includeOrderCount = canReadUnifiedOrders(grant)
  const orderTableReady = includeOrderCount && await hasUnifiedOrderTable(db)

  const orderCountCtes = orderTableReady
    ? `,
    family AS (
      SELECT customer_no AS target_no,customer_no AS member_no,
        (status<>'merged') AS expand,ARRAY[customer_no] AS visited
      FROM page
      UNION ALL
      SELECT f.target_no,child.customer_no,f.expand,f.visited || child.customer_no
      FROM family f
      JOIN public.d4u_customer_profile child ON child.merged_into_customer_no=f.member_no
      WHERE f.expand AND cardinality(f.visited)<64 AND NOT child.customer_no=ANY(f.visited)
    ),
    order_counts AS (
      SELECT f.target_no AS customer_no,count(o.id)::int AS order_count
      FROM family f
      JOIN public.d4u_order o ON o.customer_no=f.member_no AND o.deleted_at IS NULL
      GROUP BY f.target_no
    ),
    enriched AS (
      SELECT pg.*,coalesce(oc.order_count,0) AS order_count
      FROM page pg
      LEFT JOIN order_counts oc ON oc.customer_no=pg.customer_no
    )`
    : `,
    enriched AS (
      SELECT pg.*,${includeOrderCount ? '0::int' : 'NULL::int'} AS order_count
      FROM page pg
    )`

  const {rows:[result]} = await db.query<{profiles:AdminCustomerProfileSummary[],count:number}>(`
    WITH RECURSIVE matches AS (${summary}
      WHERE ($1::text IS NULL OR p.status=$1) AND ($2::text IS NULL
        OR p.customer_no ILIKE $2 ESCAPE '!' OR p.crm_id ILIKE $2 ESCAPE '!'
        OR p.display_name ILIKE $2 ESCAPE '!' OR p.phone ILIKE $2 ESCAPE '!'
        OR EXISTS (SELECT 1 FROM public.d4u_customer_identity e
          WHERE e.customer_no=p.customer_no AND e.email_normalized ILIKE $2 ESCAPE '!'))),
    page AS (SELECT * FROM matches ORDER BY updated_at DESC,customer_no LIMIT $3 OFFSET $4)${orderCountCtes}
    SELECT (SELECT count(*)::int FROM matches) AS count,
      coalesce(json_agg(enriched ORDER BY updated_at DESC,customer_no),'[]') AS profiles FROM enriched`,
    [status,pattern,limit,offset])
  return {...result,limit,offset}
}

async function detail(db:Connection,no:string,grant:StaffGrant):Promise<AdminCustomerProfileDetailResponse> {
  await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
  const {rows:[profile]} = await db.query<AdminCustomerProfileSummary>(summary+' WHERE p.customer_no=$1',[no])
  if (!profile) throw new AccountError(404,'CUSTOMER_NOT_FOUND')
  const root = await resolveRootCustomer(db,{customer_no:no})
  const family = root?.all_customer_nos ?? [no]
  const identities = (await db.query<AdminCustomerIdentity>(`SELECT i.*,
      coalesce(array_agg(DISTINCT peer.customer_no ORDER BY peer.customer_no)
        FILTER (WHERE peer.customer_no IS NOT NULL),'{}') AS conflict_peer_customer_nos
    FROM public.d4u_customer_identity i
    LEFT JOIN public.d4u_customer_identity peer ON i.status='conflict'
      AND peer.email_normalized=i.email_normalized AND peer.customer_no<>i.customer_no
      AND peer.status IN ('active','conflict')
    WHERE i.customer_no=ANY($1) GROUP BY i.id
    ORDER BY i.is_primary DESC,i.customer_no,i.email_normalized`,[family])).rows
  const merge_logs = (await db.query<AdminCustomerMergeLog>(`SELECT id,request_id,from_customer_no,to_customer_no,
    actor_id,reason,evidence_ref,moved_identities_count,created_at FROM public.d4u_customer_merge_log
    WHERE from_customer_no=ANY($1) OR to_customer_no=ANY($1) ORDER BY created_at DESC,id`,[family])).rows
  const includeOrderCount = canReadUnifiedOrders(grant)
  const empty = includeOrderCount ? 0 : null
  const {order_count,flow_count,native_count} = includeOrderCount && await hasUnifiedOrderTable(db)
    ? (await db.query<{order_count:number,flow_count:number,native_count:number}>(`SELECT count(*)::int AS order_count,
        count(*) FILTER (WHERE fulfillment_mode='bespoke')::int AS flow_count,
        count(*) FILTER (WHERE fulfillment_mode='standard')::int AS native_count
      FROM public.d4u_order WHERE deleted_at IS NULL AND customer_no=ANY($1)`,
      [await resolveCustomerProfileOrderNos(db,no)])).rows[0]
    : {order_count:empty,flow_count:empty,native_count:empty}
  return {profile:{...profile,order_count,root_customer_no:root?.root_customer_no ?? null,identities,merge_logs,
    merged_from_customer_nos:family.filter(n=>n!==(root?.root_customer_no ?? no)),order_stats:{flow_count,native_count}}}
}

export function customerProfiles(action:'list'|'detail'|'create'|'edit'|'add'|'revoke'|'preview'|'merge') {
  return async (req:AuthenticatedMedusaRequest & {staff_grant?:StaffGrant},res:MedusaResponse)=>{
    res.setHeader('Cache-Control','private, no-store')
    try {
      const iam = staffIam(req), grant = req.staff_grant
      if (!iam || iam.context!==req.auth_context) throw new AccountError(401,'IAM_LOGIN_REQUIRED')
      if (!grant || !allowsStaffRequest(grant,req.method,req.originalUrl)) throw new AccountError(403,'CUSTOMER_ACCESS_DENIED')
      if (action==='merge' && !isCustomOrderAdminMutationsEnabled())
        return denyTransition(req,res,'TRANSITION_MANAGED_BY_FLOW')
      const actor_id = iam.context.actor_id
      const result = await accountDatabase(pool()).run(async work=>{
        if (action==='list') return listCustomerProfiles(work,req.query,grant)
        fields(req.query,[])
        if (action==='merge' || action==='preview') {
          const keys = ['from_customer_no','to_customer_no','from_version','to_version']
          const b = fields(req.body,action==='preview' ? keys : [...keys,'request_id','reason','evidence_ref'])
          const pair = {from_customer_no:field(b.from_customer_no),to_customer_no:field(b.to_customer_no),
            from_version:version(b.from_version),to_version:version(b.to_version)}
          if (action==='preview') return previewCustomerMerge(work,pair)
          return mergeCustomerProfiles(work,{...pair,actor_id,request_id:field(b.request_id),
            reason:field(b.reason,1000),evidence_ref:b.evidence_ref==null ? null : field(b.evidence_ref,500)})
        }
        if (action==='create' || action==='edit') {
          const keys = ['display_name','phone','contact_channel']
          const b = fields(req.body,[...keys,action==='create'?'email':'version'])
          const optional = (key:string,max:number)=>b[key]===null ? null : b[key]===undefined ? undefined : field(b[key],max)
          const values = {display_name:optional('display_name',200),phone:optional('phone',64),
            contact_channel:optional('contact_channel',128)}
          if (action==='create') {
            const email = b.email===undefined ? undefined : field(b.email,254)
            if (!email && !Object.values(values).some(Boolean)) invalid()
            return createCustomerProfile(work,{...values,email},actor_id)
          }
          if (!keys.some(key=>Object.hasOwn(b,key))) invalid()
          return updateCustomerProfile(work,field(req.params.customerNo),{...values,version:version(b.version)})
        }
        const customer_no = field(req.params.customerNo)
        if (action==='detail') return work.transaction(db=>detail(db,customer_no,grant))
        if (action==='add') {
          const b = fields(req.body,['email','version','is_primary'])
          if (b.is_primary!==undefined && typeof b.is_primary!=='boolean') invalid()
          return addCustomerIdentity(work,{actor_id,customer_no,email:field(b.email,254),
            version:version(b.version),is_primary:b.is_primary})
        }
        const b = fields(req.body,['version'])
        return revokeCustomerIdentity(work,{customer_no,id:field(req.params.id),version:version(b.version)})
      })
      return res.status(action==='add'||action==='create'?201:200).json(result)
    } catch (error) {
      if (error instanceof AccountError) return res.status(error.status).json({code:error.code})
      if (error instanceof AccountInputError) return res.status(400).json({code:'INVALID_CUSTOMER_REQUEST'})
      return res.status(503).json({code:'CUSTOMER_MASTER_UNAVAILABLE'})
    }
  }
}
