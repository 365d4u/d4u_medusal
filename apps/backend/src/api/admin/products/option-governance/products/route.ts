import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { listProductsByOptionValue } from '../../../../../lib/admin-option-governance'
import { ProductOptionAdminError } from '../../../../../lib/admin-product-options'
import type { StaffGrant } from '../../../../../lib/staff-access'
import { managementDb } from '../../../../../lib/store-management'
import { iamEnabled } from '../../../../../modules/staff-iam/config'
import { staffIam } from '../../../../../modules/staff-iam/http'

function hasProductGrant(grant?: StaffGrant): boolean {
  if (!grant) return true
  return grant.enabled === true && (grant.super_admin === true || grant.pages.includes('products'))
}

export async function GET(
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

  const rawTitle = typeof req.query?.title === 'string' ? req.query.title : ''
  const rawValue = typeof req.query?.value === 'string' ? req.query.value : ''
  const rawLimit =
    typeof req.query?.limit === 'string' ? Number.parseInt(req.query.limit, 10) : undefined

  try {
    const result = await listProductsByOptionValue(managementDb(), rawTitle, rawValue, {
      limit: rawLimit !== undefined && Number.isFinite(rawLimit) ? rawLimit : undefined,
    })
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
