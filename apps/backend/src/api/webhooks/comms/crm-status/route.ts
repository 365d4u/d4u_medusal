import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { crmStatusWebhook } from '../../../../lib/comms/sms/crm-status'
import { CommsError } from '../../../../lib/comms/registry'
import { managementDb } from '../../../../lib/store-management'

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  try {
    const result = await crmStatusWebhook(
      managementDb(),
      Buffer.from(req.rawBody ?? ''),
      req.get('X-D4U-Timestamp') ?? '',
      req.get('X-D4U-Signature') ?? '',
    )
    return res.json(result)
  } catch (error) {
    if (error instanceof CommsError) return res.status(error.status).json({ code: error.code })
    return res.status(503).json({ code: 'webhook_unavailable' })
  }
}
