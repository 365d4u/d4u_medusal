import { createHash, timingSafeEqual } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { accountDatabase } from '../../../../../modules/customer-account/database'
import { syncCroperMedia } from '../../../../../modules/customer-account/croper-stage-media-import'
import { database } from '../../../../../modules/payment-shared/security'

const digest = (value: string) => createHash('sha256').update(value).digest()

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control','no-store')
  const expected = process.env.CROPER_STAGE_MEDIA_SYNC_TOKEN
  if (!expected?.trim()) return res.status(503).json({ok:false})
  const supplied = req.get('x-croper-sync-token')
  if (!supplied || !timingSafeEqual(digest(expected),digest(supplied))) return res.status(401).json({ok:false})
  if (!req.is('application/json') || Object.keys(req.query).length) return res.status(400).json({ok:false})
  try {
    const db = accountDatabase(database(process.env.DATABASE_URL!))
    const result = await db.run(work => syncCroperMedia(work,req.body))
    if (!result) return res.status(400).json({ok:false})
    return res.json(result)
  } catch {
    // Never expose report IDs, URLs, tokens or driver errors to the caller.
    return res.status(503).json({ok:false})
  }
}
