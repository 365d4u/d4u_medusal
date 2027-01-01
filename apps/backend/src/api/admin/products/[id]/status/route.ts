import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { internalProduct } from '../../../../../lib/admin-product-status'
import { runPgTransaction } from '../../../../../db/pg-reader'
import { canPublishProducts, type StaffGrant } from '../../../../../lib/staff-access'
import { markAuditCommitted, productStatusAudit } from '../../../../../lib/staff-audit'
import { iamEnabled } from '../../../../../modules/staff-iam/config'
import { staffIam } from '../../../../../modules/staff-iam/http'
import type { StaffProductStatusResult } from '../../../../../shared/contracts'

export async function POST(req: AuthenticatedMedusaRequest & { staff_grant?: StaffGrant }, res: MedusaResponse) {
  const start = performance.now()
  res.setHeader('Cache-Control','private, no-store')
  const actor = req.auth_context
  if (actor?.actor_type !== 'user' || !actor.actor_id || (iamEnabled() && staffIam(req)?.context !== actor))
    return res.sendStatus(401)
  if (!canPublishProducts(req.staff_grant)) return res.sendStatus(403)

  const { id } = req.params
  const body = req.body as { status?:unknown }
  if (!/^prod_[\w-]{1,80}$/.test(id) || !body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== 1 || !Object.hasOwn(body,'status') ||
      (body.status !== 'published' && body.status !== 'draft'))
    return res.status(400).json({code:'INVALID_PRODUCT_STATUS_REQUEST'})
  const status = body.status
  const result = await runPgTransaction(async db => {
    // Lock both the source state and the reserved SKU/metadata before deciding what can change.
    const { rows:[product] } = await db.query('SELECT status,handle,metadata FROM public.product WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[id])
    if (!product) return { error:404, code:'PRODUCT_NOT_FOUND' }
    const { rows:variants } = await db.query('SELECT sku,metadata FROM public.product_variant WHERE product_id=$1 AND deleted_at IS NULL FOR UPDATE',[id])
    if (internalProduct({ ...product,variants })) return { error:403, code:'INTERNAL_PRODUCT' }
    if (product.status !== 'draft' && product.status !== 'published')
      return { error:409, code:'PRODUCT_STATUS_CONFLICT' }

    if (product.status !== status) {
      const { rows:[updated] } = await db.query(`UPDATE public.product SET status = $2, updated_at = now()
        WHERE id = $1 AND deleted_at IS NULL RETURNING status`,[id,status])
      if (updated?.status !== status) throw new Error('Product status update failed')
    }
    const audit = productStatusAudit(req,{product_id:id,before_status:product.status,after_status:status},start)
    await db.query(`INSERT INTO public.d4u_staff_audit_log
      SELECT * FROM jsonb_populate_record(NULL::public.d4u_staff_audit_log,$1::jsonb)`,[JSON.stringify(audit)])
    return { error:null }
  })
  if (result.error) return res.status(result.error).json({code:result.code})
  markAuditCommitted(req)
  return res.json({product:{id,status}} satisfies StaffProductStatusResult)
}
