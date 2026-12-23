import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { customerOrderAttribution } from '../adapters/order-center-query'
import type { Connection } from '../modules/customization/store'
import { accountDatabase } from '../modules/customer-account/database'
import { AccountError } from '../modules/customer-account/errors'
import { addCustomerIdentity, mergeCustomerProfiles, resolveRootCustomer, revokeCustomerIdentity } from '../modules/customer-account/customer-master'
import { familyOrderGrant, validFlowOrder } from '../modules/customer-account/flow-products-read'
import { staffIam } from '../modules/staff-iam/http'
import { pool } from '../modules/staff-iam/store'
import { AccountInputError, type AdminCustomerIdentity, type AdminCustomerMergeLog,
  type AdminCustomerProfileSummary, type AdminCustomerProfileListResponse, type AdminCustomerProfileDetailResponse } from '../shared/contracts'
import { allowsStaffRequest, authorizedOrderKinds, type StaffGrant } from './staff-access'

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

const summary = `SELECT p.*,i.email_normalized AS primary_email FROM public.d4u_customer_profile p
  LEFT JOIN public.d4u_customer_identity i ON i.customer_no=p.customer_no AND i.status='active' AND i.is_primary`

async function list(db:Connection,query:unknown):Promise<AdminCustomerProfileListResponse> {
  const input = fields(query,['q','status','limit','offset'])
  const limit = integer(input.limit,20), offset = integer(input.offset,0)
  const status = input.status===undefined ? null : field(input.status)
  if (!limit || limit>100 || (status && !['active','hold','merged'].includes(status))) invalid()
  const term = input.q===undefined || input.q==='' ? null : field(input.q,254)
  const pattern = term && '%'+term.replace(/[!%_]/g,'!$&')+'%'
  const {rows:[result]} = await db.query<{profiles:AdminCustomerProfileSummary[],count:number}>(`
    WITH matches AS (${summary}
      WHERE ($1::text IS NULL OR p.status=$1) AND ($2::text IS NULL
        OR p.customer_no ILIKE $2 ESCAPE '!' OR p.crm_id ILIKE $2 ESCAPE '!'
        OR p.display_name ILIKE $2 ESCAPE '!' OR p.phone ILIKE $2 ESCAPE '!'
        OR EXISTS (SELECT 1 FROM public.d4u_customer_identity e
          WHERE e.customer_no=p.customer_no AND e.email_normalized ILIKE $2 ESCAPE '!'))),
    page AS (SELECT * FROM matches ORDER BY updated_at DESC,customer_no LIMIT $3 OFFSET $4)
    SELECT (SELECT count(*)::int FROM matches) AS count,
      coalesce(json_agg(page ORDER BY updated_at DESC,customer_no),'[]') AS profiles FROM page`,
    [status,pattern,limit,offset])
  return {...result,limit,offset}
}

async function detail(db:Connection,no:string,grant:StaffGrant):Promise<AdminCustomerProfileDetailResponse> {
  await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
  const {rows:[profile]} = await db.query<AdminCustomerProfileSummary>(summary+' WHERE p.customer_no=$1',[no])
  if (!profile) throw new AccountError(404,'CUSTOMER_NOT_FOUND')
  const root = await resolveRootCustomer(db,{customer_no:no})
  const family = root?.all_customer_nos ?? [no]
  const identities = (await db.query<AdminCustomerIdentity>(`SELECT * FROM public.d4u_customer_identity
    WHERE customer_no=ANY($1) ORDER BY is_primary DESC,customer_no,email_normalized`,[family])).rows
  const merge_logs = (await db.query<AdminCustomerMergeLog>(`SELECT id,request_id,from_customer_no,to_customer_no,
    actor_id,reason,evidence_ref,moved_identities_count,created_at FROM public.d4u_customer_merge_log
    WHERE from_customer_no=ANY($1) OR to_customer_no=ANY($1) ORDER BY created_at DESC,id`,[family])).rows
  const kinds = authorizedOrderKinds(grant)
  const flow_count = kinds.includes('custom') ? (await db.query(`SELECT count(*)::int AS n
    FROM public.d4u_flow_order_staging s WHERE ${validFlowOrder} AND ${familyOrderGrant}`,[family])).rows[0].n : null
  const native_count = kinds.length ? (await db.query(`SELECT count(*)::int AS n FROM (${customerOrderAttribution}) v
    WHERE customer_id=ANY($2)`,[kinds,root?.active_medusa_customer_ids ?? []])).rows[0].n : null
  return {profile:{...profile,root_customer_no:root?.root_customer_no ?? null,identities,merge_logs,
    merged_from_customer_nos:family.filter(n=>n!==(root?.root_customer_no ?? no)),order_stats:{flow_count,native_count}}}
}

export function customerProfiles(action:'list'|'detail'|'add'|'revoke'|'merge') {
  return async (req:AuthenticatedMedusaRequest & {staff_grant?:StaffGrant},res:MedusaResponse)=>{
    res.setHeader('Cache-Control','private, no-store')
    try {
      const iam = staffIam(req), grant = req.staff_grant
      if (!iam || iam.context!==req.auth_context) throw new AccountError(401,'IAM_LOGIN_REQUIRED')
      if (!grant || !allowsStaffRequest(grant,req.method,req.originalUrl)) throw new AccountError(403,'CUSTOMER_ACCESS_DENIED')
      const actor_id = iam.context.actor_id
      const result = await accountDatabase(pool()).run(async work=>{
        if (action==='list') return list(work,req.query)
        fields(req.query,[])
        if (action==='merge') {
          const b = fields(req.body,['request_id','from_customer_no','to_customer_no','from_version','to_version','reason','evidence_ref'])
          return mergeCustomerProfiles(work,{actor_id,request_id:field(b.request_id),
            from_customer_no:field(b.from_customer_no),to_customer_no:field(b.to_customer_no),
            from_version:version(b.from_version),to_version:version(b.to_version),
            reason:field(b.reason,1000),evidence_ref:b.evidence_ref==null ? null : field(b.evidence_ref,500)})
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
      return res.status(action==='add'?201:200).json(result)
    } catch (error) {
      if (error instanceof AccountError) return res.status(error.status).json({code:error.code})
      if (error instanceof AccountInputError) return res.status(400).json({code:'INVALID_CUSTOMER_REQUEST'})
      return res.status(503).json({code:'CUSTOMER_MASTER_UNAVAILABLE'})
    }
  }
}
