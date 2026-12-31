import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { randomUUID } from 'node:crypto'
import { accountDatabase } from '../../../../../modules/customer-account/database'
import { updateWishlist } from '../../../../../modules/legacy-content/product-favorites'
import { database } from '../../../../../modules/payment-shared/security'
import { legacyContentService } from '../../../../../modules/legacy-content'
import { AccountInputError, accountInput } from '../../../../../shared/contracts'

async function wishlist(req: AuthenticatedMedusaRequest) {
  const content = legacyContentService(req.scope)
  const [row] = await content.listContentRecords({key:`wishlist:${req.auth_context.actor_id}`})
  return (row?.payload?.ids ?? []) as string[]
}

export async function GET(req: AuthenticatedMedusaRequest,res: MedusaResponse) {
  res.json({ids:await wishlist(req)})
}

export async function POST(req: AuthenticatedMedusaRequest,res: MedusaResponse) {
  try {
    if ((req.body as {action?:unknown})?.action === 'share') {
      accountInput.wishlistShare(req.body)
      const ids = await wishlist(req)
      if (!ids.length) return res.status(400).json({message:'Your wishlist is empty'})
      const token = randomUUID(), expires_at = Date.now()+7*86400000
      await legacyContentService(req.scope).createContentRecords({key:`share:${token}`,payload:{ids,expires_at}})
      return res.json({token,expires_at})
    }
    const input = accountInput.wishlist(req.body)
    const db = accountDatabase(database(process.env.DATABASE_URL!))
    const result = await db.run(work=>work.transaction(tx=>updateWishlist(tx,req.auth_context.actor_id,input)))
    if (!result) return res.status(404).json({message:'Product not found'})
    return res.json(result)
  } catch (error) {
    if (error instanceof AccountInputError) return res.status(400).json({code:'INVALID_INPUT'})
    throw error
  }
}
