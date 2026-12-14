import { Modules,MedusaError } from '@medusajs/framework/utils'
import { randomUUID } from 'node:crypto'
import { assignIam } from '../../../modules/staff-iam/store'
import { iamEnabled } from '../../../modules/staff-iam/config'
import { database } from '../../../modules/payment-shared/security'
import { CUSTOM_ORDER_ROLES,STAFF_PAGES,currentStaffGrant,readAccessRecord,automaticFeishuAccess } from '../../../lib/staff-access'
import { feishuIdentity,feishuPermissions } from '../../../lib/feishu-access'

async function requireManager(req:any){
  const grant=await currentStaffGrant(req.auth_context.actor_id)
  if(!grant?.enabled||!grant.super_admin)throw new MedusaError(MedusaError.Types.FORBIDDEN,'Only a super administrator can allocate staff access')
}
export const AUTHENTICATE = false

export async function GET(req:any,res:any){
  await requireManager(req)
  const db=database(process.env.DATABASE_URL!)
  const users=await db.query(`SELECT u.id,u.email,u.first_name,u.last_name,r.payload AS grant FROM "user" u LEFT JOIN d4u_content_record r ON r.key='staff:'||u.id AND r.deleted_at IS NULL WHERE u.deleted_at IS NULL ORDER BY u.created_at`)
  const records=await db.query(`SELECT key,payload FROM d4u_content_record WHERE (key LIKE 'feishu-seen:%' OR key LIKE 'feishu-binding:%') AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1000`)
  const iam_identities=iamEnabled()?(await db.query(`SELECT b.id,b.issuer,b.subject,b.display_name,b.email,
    b.avatar_url,b.upstream_provider,b.upstream_subject,b.user_id,b.last_login_at,r.payload AS grant
    FROM d4u_staff_iam_binding b LEFT JOIN "user" u ON u.id=b.user_id AND u.deleted_at IS NULL
    LEFT JOIN d4u_content_record r ON r.key='staff:'||u.id AND r.deleted_at IS NULL
    WHERE b.issuer=$1 ORDER BY b.last_login_at DESC`,[process.env.IAM_ISSUER])).rows:[]
  res.json({iam_enabled:iamEnabled(),iam_identities,automatic:automaticFeishuAccess(),users:await Promise.all(users.rows.map(async user=>({...user,grant:await currentStaffGrant(user.id)}))),identities:records.rows.filter(r=>r.key.startsWith('feishu-seen:')).map(r=>({...r.payload,binding:records.rows.find(b=>b.key==='feishu-binding:'+r.payload.identity)?.payload||null})),pages:STAFF_PAGES.map(({id,label})=>({id,label})),self:req.auth_context.actor_id})
}
export async function POST(req:any,res:any){
  await requireManager(req)
  if(automaticFeishuAccess())throw new MedusaError(MedusaError.Types.NOT_ALLOWED,'Feishu roles are automatic. Ordinary staff can create and view invoices. Administrators are managed by the verified identity allowlist.')
  const b=req.body||{},actor=req.auth_context.actor_id
  if(!Array.isArray(b.pages)||b.pages.some((p:any)=>!STAFF_PAGES.some(x=>x.id===p)))throw new MedusaError(MedusaError.Types.INVALID_DATA,'Invalid page selection')
  if ('iam_binding_id' in b || 'iam_subject' in b || 'iam_issuer' in b) {
    if(!iamEnabled())throw new MedusaError(MedusaError.Types.NOT_ALLOWED,'Staff IAM is disabled')
    return res.json(await assignIam(req.scope,b,actor))
  }
  if(iamEnabled()&&b.identity)throw new MedusaError(MedusaError.Types.NOT_ALLOWED,'Use a verified IAM identity')
  let identity:any=null
  if(b.identity){
    identity=await readAccessRecord('feishu-seen:'+String(b.identity))
    if(!identity||feishuIdentity(identity.user)!==b.identity)throw new MedusaError(MedusaError.Types.INVALID_DATA,'Choose a verified Feishu identity')
    feishuPermissions(identity.user)
  }
  let id=String(b.user_id||'')
  if(!id){
    if(!identity)throw new MedusaError(MedusaError.Types.INVALID_DATA,'A verified Feishu identity is required to allocate a new account')
    const binding=await readAccessRecord('feishu-binding:'+b.identity)
    if(binding?.user_id)id=binding.user_id
    else {
      // No automatic email matching. A fresh SSO-only account has no password identity.
      const service=req.scope.resolve(Modules.USER)
      const user=await service.createUsers({email:`feishu-${randomUUID()}@staff.invalid`,first_name:identity.user.name||'Feishu staff'})
      id=user.id
    }
  }
  const found=await database(process.env.DATABASE_URL!).query('SELECT id FROM "user" WHERE id=$1 AND deleted_at IS NULL',[id])
  if(!found.rows.length)throw new MedusaError(MedusaError.Types.INVALID_DATA,'Administrator account not found')
  if(id===actor&&(b.enabled!==true||b.super_admin!==true))throw new MedusaError(MedusaError.Types.INVALID_DATA,'Use another super administrator to remove your own administrator access')
  const previous=await currentStaffGrant(id)
  const role=b.custom_order_role??previous?.custom_order_role??'staff'
  if(!CUSTOM_ORDER_ROLES.includes(role))throw new MedusaError(MedusaError.Types.INVALID_DATA,'Invalid custom order role')
  const grant={enabled:b.enabled===true,super_admin:b.super_admin===true,pages:[...new Set(b.pages)],create_invoices:b.create_invoices===true,manage_payment_limit:b.manage_payment_limit===true,custom_order_role:role,updated_by:actor,updated_at:new Date().toISOString()}
  const db=await database(process.env.DATABASE_URL!).connect()
  try{
    await db.query('BEGIN')
    for(const [key,payload] of [['staff:'+id,grant],...(identity?[['feishu-binding:'+b.identity,{user_id:id,enabled:grant.enabled,updated_by:actor}]]:[]),['staff-audit:'+randomUUID(),{user_id:id,actor,previous,grant,identity:b.identity||null,at:new Date().toISOString()}]] as [string,any][]){
      await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO UPDATE SET payload=EXCLUDED.payload,updated_at=now()`,['access_'+randomUUID(),key,JSON.stringify(payload)])
    }
    await db.query('COMMIT')
  }catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
  res.json({user_id:id,grant})
}
