import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { handleR2VideoUpload } from '../../../lib/r2-video-upload'

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const auth = req.auth_context
  if (auth?.actor_type !== 'user' || !auth.actor_id) {
    return res.status(401).json({ message: 'Administrator sign-in is required.' })
  }
  return handleR2VideoUpload(req.body, { kind: 'admin', actorId: auth.actor_id }, res)
}
