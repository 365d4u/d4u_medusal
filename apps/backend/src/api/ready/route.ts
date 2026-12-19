import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { runtimePreflight } from '../../lib/runtime-preflight'

export async function GET(_req: MedusaRequest,res: MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  try {
    await runtimePreflight()
    return res.status(200).json({ready:true})
  } catch {
    return res.status(503).json({ready:false})
  }
}
