import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Modules } from '@medusajs/framework/utils'
import { internalProduct } from '../../../../../lib/admin-product-status'
import { productTransaction } from '../../../../../lib/product-transaction'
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
  const products = req.scope.resolve(Modules.PRODUCT)
  const result = await productTransaction(products,async em => {
    // Lock both the source state and the reserved SKU/metadata before deciding what can change.
    const [product] = await em.execute('SELECT status,handle,metadata FROM product WHERE id=? AND deleted_at IS NULL FOR UPDATE',[id])
    if (!product) return { error:404, code:'PRODUCT_NOT_FOUND' }
    const variants = await em.execute('SELECT sku,metadata FROM product_variant WHERE product_id=? AND deleted_at IS NULL FOR UPDATE',[id])
    if (internalProduct({ ...product,variants })) return { error:403, code:'INTERNAL_PRODUCT' }
    if (product.status !== 'draft' && product.status !== 'published')
      return { error:409, code:'PRODUCT_STATUS_CONFLICT' }

    if (product.status !== status) {
      const updated = await products.updateProducts(id,{status},{transactionManager:em})
      if (updated.status !== status) throw new Error('Product status update failed')
      await em.flush()
    }
    const audit = productStatusAudit(req,{product_id:id,before_status:product.status,after_status:status},start)
    await em.execute(`INSERT INTO public.d4u_staff_audit_log
      SELECT * FROM jsonb_populate_record(NULL::public.d4u_staff_audit_log,?::jsonb)`,[JSON.stringify(audit)])
    return { error:null }
  })
  if (result.error) return res.status(result.error).json({code:result.code})
  markAuditCommitted(req)
  return res.json({product:{id,status}} satisfies StaffProductStatusResult)
}
