import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Modules } from '@medusajs/framework/utils'
import { readOptionLibraryBestEffort } from '../../../../lib/admin-option-governance'
import { listProductOptionSuggestions } from '../../../../lib/admin-product-options'
import type { StaffGrant } from '../../../../lib/staff-access'
import { iamEnabled } from '../../../../modules/staff-iam/config'
import { staffIam } from '../../../../modules/staff-iam/http'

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
  const rawLimit = typeof req.query?.limit === 'string' ? Number.parseInt(req.query.limit, 10) : undefined
  const products = req.scope.resolve(Modules.PRODUCT)
  const library = await readOptionLibraryBestEffort()
  const result = await listProductOptionSuggestions(products, rawTitle, {
    limit: rawLimit !== undefined && Number.isFinite(rawLimit) ? rawLimit : undefined,
    library,
  })
  return res.json(result)
}
