import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { hubActor } from '../../../lib/marketing-hub/auth'

// Register the bare prefix so Medusa does not apply its native admin authentication.
export const AUTHENTICATE = false
export function GET(req:MedusaRequest,res:MedusaResponse) {
  if (!hubActor(req)) return res.status(401).json({code:'MARKETING_HUB_AUTH_REQUIRED'})
  return res.sendStatus(404)
}
