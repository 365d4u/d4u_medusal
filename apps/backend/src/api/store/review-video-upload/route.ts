import { reviewUploadAccess } from '../../../lib/feedback-access'
import type { MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { handleR2VideoUpload } from '../../../lib/r2-video-upload'

export async function POST(req: MedusaStoreRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  const complete = (req.body as { action?: unknown } | null)?.action === 'complete'
  const access = await reviewUploadAccess(req,res,complete ? 'complete' : 'prepare')
  if (!access) return
  return handleR2VideoUpload(access.input, access, res)
}
