import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { handleR2MediaUpload } from '../../../../lib/r2-media-upload'

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  return handleR2MediaUpload(req, res, 'admin-product', 'complete')
}
