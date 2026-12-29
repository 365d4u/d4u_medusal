import { createHash,timingSafeEqual } from 'node:crypto'
import type { MedusaRequest,MedusaResponse } from '@medusajs/framework/http'
import { flowApplyRequest,flowStateQuery,flowTransfer } from '../shared/contracts'
import { accountDatabase } from '../modules/customer-account/database'
import { AccountError } from '../modules/customer-account/errors'
import { applyFlowBatch,syncState } from '../modules/customer-account/flow-sync'
import { finishTransfer } from '../modules/customer-account/flow-sync-media'
import { pool } from '../modules/staff-iam/store'

const digest=(value:string)=>createHash('sha256').update(value).digest()
export function flowSyncApi(action:'state'|'apply-batch'|'media-transferred') {
  return async (req:MedusaRequest,res:MedusaResponse)=>{
    res.setHeader('Cache-Control','private, no-store')
    const expected=process.env.FLOW_SYNC_API_TOKEN, supplied=req.headers['x-flow-sync-token']
    if (!expected?.trim()) return res.status(503).json({code:'FLOW_SYNC_DISABLED'})
    if (typeof supplied!=='string' || !timingSafeEqual(digest(expected),digest(supplied)))
      return res.status(401).json({code:'FLOW_SYNC_UNAUTHORIZED'})
    try {
      const input=action==='state'?flowStateQuery.safeParse(req.query):
        action==='apply-batch'?flowApplyRequest.safeParse(req.body):flowTransfer.safeParse(req.body)
      if (!input.success) return res.status(400).json({code:'FLOW_SYNC_INVALID'})
      const data=input.data
      const result=await accountDatabase(pool()).run(work=>work.transaction<unknown>(async db=>{
        if ('media_limit' in data) return syncState(db,data.media_limit,data.claim==='1',data.reconcile==='1',data.conflicts==='1')
        if ('job_id' in data) return finishTransfer(db,data)
        return applyFlowBatch(db,data)
      }))
      return res.json(result)
    } catch (error) {
      if (error instanceof AccountError) return res.status(error.status).json({code:error.code})
      return res.status(503).json({code:'FLOW_SYNC_UNAVAILABLE'})
    }
  }
}
