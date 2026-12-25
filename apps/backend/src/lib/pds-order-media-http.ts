import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { ZodError } from 'zod'
import { cliAuthorization, cliIdentity } from '../modules/staff-iam/cli'
import { iamConfig, iamEnabled } from '../modules/staff-iam/config'
import { staffIam } from '../modules/staff-iam/http'
import { pool } from '../modules/staff-iam/store'
import { accountDatabase } from '../modules/customer-account/database'
import { AccountError } from '../modules/customer-account/errors'
import { commitPdsMedia, planPdsMedia, presignPdsMedia, type PdsActor } from '../modules/customer-account/pds-order-media'
import { currentStaffGrant } from './staff-access'
import { markAuditCommitted } from './staff-audit'

const actors = new WeakMap<object,PdsActor>()

// CLI credentials are IAM envelopes, never native Medusa JWTs. Browser sessions
// have already passed authenticateStaffIam's origin and session checks.
export async function requirePdsOrderMedia(req:MedusaRequest,res:MedusaResponse,next:()=>void) {
  res.setHeader('Cache-Control','private, no-store')
  const denied = ()=>res.status(401).json({code:'IAM_LOGIN_REQUIRED'})
  if (!iamEnabled()) return denied()
  try {
    const cli = req.get('Authorization')!==undefined
    const id = cli ? (await cliIdentity(iamConfig(),cliAuthorization(req)))?.user.user_id : staffIam(req)?.context.actor_id
    if (!id) return denied()
    const grant = await currentStaffGrant(id)
    if (!grant?.enabled || !(grant.super_admin || grant.pages.includes('orders') || grant.pages.includes('custom-orders')))
      return res.status(403).json({code:'ORDER_ACCESS_DENIED'})
    actors.set(req,{id,cli})
  } catch { return res.status(503).json({code:'IAM_UNAVAILABLE'}) }
  next()
}

export function pdsOrderMedia(action:'plan'|'presign'|'commit') {
  return async (req:MedusaRequest,res:MedusaResponse)=>{
    const actor = actors.get(req)
    if (!actor) return res.status(401).json({code:'IAM_LOGIN_REQUIRED'})
    try {
      const database = accountDatabase(pool())
      const result = action==='plan' ? await planPdsMedia(database,req.body,actor) :
        action==='presign' ? await presignPdsMedia(req.body,actor) : await commitPdsMedia(database,req.body,actor)
      // Only successful inserts have a transactional audit. Successful dry runs,
      // presigns and skipped stages must not generate implicit POST writes.
      markAuditCommitted(req)
      return res.status(200).json(result)
    } catch (error) {
      if (error instanceof ZodError) return res.status(400).json({code:'INVALID_PDS_REQUEST'})
      if (error instanceof AccountError) return res.status(error.status).json({code:error.code})
      return res.status(503).json({code:'PDS_IMPORT_UNAVAILABLE'})
    }
  }
}
