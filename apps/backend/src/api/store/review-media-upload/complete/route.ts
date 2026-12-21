import type { MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { handleR2MediaUpload } from '../../../../lib/r2-media-upload'

export async function POST(req: MedusaStoreRequest, res: MedusaResponse) {
  return handleR2MediaUpload(req, res, 'store-review', 'complete')
}
