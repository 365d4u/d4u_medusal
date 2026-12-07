import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { handleR2VideoUpload } from '../../../lib/r2-video-upload'

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  return handleR2VideoUpload(req.body, { kind: 'review' }, res)
}
