import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { z } from 'zod'
import { staffIam } from '../../../../modules/staff-iam/http'
import { pool } from '../../../../modules/staff-iam/store'
import { auditChannels, auditOutcomes, type StaffAuditPage } from '../../../../shared/contracts'

export const AUTHENTICATE = false
const date = z.string().datetime({offset:true}).or(z.string().date())
const input = z.object({
  q:z.string().trim().max(100).optional(), actor_id:z.string().max(128).optional(),
  source_channel:z.enum(auditChannels).optional(), outcome:z.enum(auditOutcomes).optional(),
  http_method:z.enum(['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS']).optional(),
  from:date.optional(), to:date.optional(),
  limit:z.coerce.number().int().min(1).max(100).default(50),
  offset:z.coerce.number().int().min(0).max(2147483647).default(0),
}).strict()

export async function GET(req: MedusaRequest,res: MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  const iam = staffIam(req)
  // requireStaffAccess resolves the current directory grant on every request.
  if (!iam || iam.context !== (req as any).auth_context || (req as any).staff_grant?.super_admin !== true)
    return res.sendStatus(403)
  const parsed = input.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({code:'INVALID_AUDIT_FILTER'})
  const {q,from,to,limit,offset,...filters} = parsed.data
  const values: string[] = []
  const terms = Object.entries(filters).map(([key,value]) => key+'=$'+values.push(value))
  if (from) terms.push('occurred_at >= $'+values.push(from))
  if (to) terms.push('occurred_at <= $'+values.push(to))
  if (q) {
    const param = '$'+values.push('%'+q.replace(/[\\%_]/g,'\\$&')+'%')
    terms.push('('+['actor_name','actor_id','resource_id','action'].map(k => k+' ILIKE '+param).join(' OR ')+')')
  }
  const base = ' FROM public.d4u_staff_audit_log'+(terms.length ? ' WHERE '+terms.join(' AND ') : '')
  const {rows:[page]} = await pool().query(`SELECT (SELECT count(*)::int ${base}) AS count,
    COALESCE((SELECT json_agg(log) FROM (SELECT * ${base} ORDER BY occurred_at DESC,id DESC
    LIMIT $${values.length+1} OFFSET $${values.length+2}) log),'[]') AS logs`,[...values,limit,offset])
  return res.json({logs:page.logs,count:page.count,limit,offset} satisfies StaffAuditPage)
}
