import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { progressAccess } from '../../../../../lib/order-progress-http'
import { database } from '../../../../../modules/payment-shared/security'

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  if (!progressAccess(req,res)) return
  try {
    const { rows:[link] } = await database(process.env.DATABASE_URL!).query(
      `UPDATE public.d4u_order_progress_link SET revoked_at=coalesce(revoked_at,now())
        WHERE id=$1 RETURNING id,revoked_at`, [req.params.id])
    if (!link) return res.status(404).json({code:'NOT_FOUND'})
    return res.json(link)
  } catch {
    return res.status(503).json({code:'PROGRESS_UNAVAILABLE'})
  }
}
