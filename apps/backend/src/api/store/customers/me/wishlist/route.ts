import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { randomUUID } from 'node:crypto'
import { Modules } from '@medusajs/framework/utils'
import { database } from '../../../../../modules/payment-shared/security'
import { LEGACY_CONTENT } from '../../../../../modules/legacy-content'
import { AccountInputError, accountInput, type WishlistResult } from '../../../../../shared/contracts'

async function wishlist(req: AuthenticatedMedusaRequest) {
  const content = req.scope.resolve(LEGACY_CONTENT)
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
      await req.scope.resolve(LEGACY_CONTENT).createContentRecords({key:`share:${token}`,payload:{ids,expires_at}})
      return res.json({token,expires_at})
    }
    const { product_id:id, action = 'toggle' } = accountInput.wishlist(req.body)
    if (action !== 'remove' && !(await req.scope.resolve(Modules.PRODUCT).listProducts({id,status:'published'})).length)
      return res.status(404).json({message:'Product not found'})

    // Serialize concurrent changes on the customer's unique key. Compute and
    // return membership from the same write, including the first insertion.
    const key = 'wishlist:'+req.auth_context.actor_id
    const {rows:[row]} = await database(process.env.DATABASE_URL!).query(`
      INSERT INTO d4u_content_record AS w (id,key,payload,created_at,updated_at)
      VALUES ($1,$2,jsonb_build_object('ids',CASE WHEN $4='remove' THEN '[]'::jsonb
        ELSE jsonb_build_array($3::text) END),now(),now())
      ON CONFLICT (key) WHERE deleted_at IS NULL DO UPDATE SET
        payload=jsonb_set(w.payload,'{ids}',CASE
          WHEN $4='remove' OR ($4='toggle' AND w.payload->'ids' ? $3) THEN coalesce(w.payload->'ids','[]'::jsonb) - $3::text
          WHEN w.payload->'ids' ? $3 THEN w.payload->'ids'
          ELSE coalesce(w.payload->'ids','[]'::jsonb) || jsonb_build_array($3::text)
        END),updated_at=now()
      RETURNING payload->'ids' AS ids`,['wish_'+randomUUID(),key,id,action])
    return res.json({ids:row.ids,saved:row.ids.includes(id)} satisfies WishlistResult)
  } catch (error) {
    if (error instanceof AccountInputError) return res.status(400).json({code:'INVALID_INPUT'})
    throw error
  }
}
