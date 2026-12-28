import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { telnyxWebhook } from '../../../../lib/comms/sms/service'
import { CommsError } from '../../../../lib/comms/registry'
import { managementDb } from '../../../../lib/store-management'

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  try {
    const result = await telnyxWebhook(
      managementDb(),
      Buffer.from(req.rawBody ?? ''),
      req.get('telnyx-timestamp') ?? '',
      req.get('telnyx-signature-ed25519') ?? '',
    )
    res.json(result)
  } catch (error) {
    if (error instanceof CommsError) return res.status(error.status).json({ code: error.code })
    res.status(503).json({ code: 'webhook_unavailable' })
  }
}
