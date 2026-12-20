import { feedbackActor } from '../../../lib/feedback-access'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { handleR2VideoUpload } from '../../../lib/r2-video-upload'

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const complete = (req.body as { action?: unknown } | null)?.action === 'complete'
  const actorId = await feedbackActor(req, res, complete ? 'media-complete' : 'media')
  if (!actorId) return
  return handleR2VideoUpload(req.body, { kind: 'review', actorId }, res)
}
