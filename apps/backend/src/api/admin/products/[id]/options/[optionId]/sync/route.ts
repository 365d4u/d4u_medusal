import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Modules } from '@medusajs/framework/utils'
import {
  ProductOptionAdminError,
  syncProductOptionAndVariants,
} from '../../../../../../../lib/admin-product-options'
import type { StaffGrant } from '../../../../../../../lib/staff-access'
import { iamEnabled } from '../../../../../../../modules/staff-iam/config'
import { staffIam } from '../../../../../../../modules/staff-iam/http'

function hasProductGrant(grant?: StaffGrant): boolean {
  if (!grant) return true
  return grant.enabled === true && (grant.super_admin === true || grant.pages.includes('products'))
}

export async function POST(
  req: AuthenticatedMedusaRequest & { staff_grant?: StaffGrant },
  res: MedusaResponse
) {
  res.setHeader('Cache-Control', 'private, no-store')
  const actor = req.auth_context
  if (actor?.actor_type !== 'user' || !actor.actor_id || (iamEnabled() && staffIam(req)?.context !== actor)) {
    return res.sendStatus(401)
  }
  if (!hasProductGrant(req.staff_grant)) {
    return res.sendStatus(403)
  }

  const productId = req.params.id
  const optionId = req.params.optionId
  const products = req.scope.resolve(Modules.PRODUCT)

  try {
    const result = await syncProductOptionAndVariants(
      { products, scope: req.scope },
      { productId, optionId, body: req.body }
    )
    return res.status(200).json(result)
  } catch (err) {
    if (err instanceof ProductOptionAdminError) {
      return res.status(err.status).json({
        code: err.code,
        message: err.message,
        ...(err.details ?? {}),
      })
    }
    throw err
  }
}
