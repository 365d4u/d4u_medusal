import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { cartAccessError, mergeCartAttribution } from '../../../../lib/storefront-cart-access'
import { withCartLock } from '../../../../modules/storefront-checkout/database'
import { parseAttributionV1 } from '../../../../shared/contracts'

// Delegate projection, address changes, events and tax refresh to the installed
// native handler. Medusa's update workflow commits on its own connection.
import * as native from '@medusajs/medusa/api/store/carts/[id]/route'
export const GET = native.GET

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  return withCartLock(req.params.id,async db=>{
    const error = await cartAccessError(req,req.params.id,db)
    if (error) return res.status(error[0]).json({code:error[1]})
    const body = req.validatedBody as {metadata?: Record<string,unknown> | null}
    if (body.metadata === null || (body.metadata && !Object.keys(body.metadata).length)) delete body.metadata
    if (body.metadata && Object.hasOwn(body.metadata,'d4u_attribution_v1')) {
      const incoming = parseAttributionV1(body.metadata.d4u_attribution_v1)
      const {rows:[cart]} = await db.query("SELECT metadata->'d4u_attribution_v1' AS attribution FROM cart WHERE id=$1",[req.params.id])
      body.metadata.d4u_attribution_v1 = mergeCartAttribution(cart.attribution ?? {},incoming)
    }
    return native.POST(req as Parameters<typeof native.POST>[0],res)
  })
}
