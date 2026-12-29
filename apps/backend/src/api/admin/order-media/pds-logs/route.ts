import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { pool } from '../../../../modules/staff-iam/store'
import { logQuery, readLogs } from '../../../../lib/pds-media/logs'

export async function GET(req:MedusaRequest,res:MedusaResponse) {
  const filters = logQuery.safeParse(req.query)
  if (!filters.success) return res.status(400).json({code:'INVALID_PDS_LOG_QUERY'})
  try {
    return res.json(await readLogs(pool(),filters.data))
  } catch {
    return res.status(503).json({code:'PDS_LOGS_UNAVAILABLE'})
  }
}
