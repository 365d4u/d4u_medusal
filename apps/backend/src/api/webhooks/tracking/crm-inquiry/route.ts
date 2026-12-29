import { createHmac, timingSafeEqual } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { CrmInquiryWebhookSchema, TrackingInputError } from '../../../../shared/contracts'
import type TrackingService from '../../../../modules/tracking/service'
import { enqueueCrmInquiry } from '../../../../lib/tracking/crm-inquiry'

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const secret = process.env.MEDUSA_TRACKING_WEBHOOK_SECRET
  const timestamp = req.get('X-D4U-Timestamp') ?? ''
  const signature = /^sha256=([0-9a-f]{64})$/i.exec(req.get('X-D4U-Signature') ?? '')
  const raw = req.rawBody
  if (!secret?.trim() || !raw || !signature || !/^\d{1,12}$/.test(timestamp) ||
      Math.abs(Math.floor(Date.now()/1000)-Number(timestamp))>300)
    return res.status(401).json({ok:false})
  const expected = createHmac('sha256',secret).update(timestamp+'.').update(raw).digest()
  if (!timingSafeEqual(expected,Buffer.from(signature[1],'hex'))) return res.status(401).json({ok:false})

  // Parse only the authenticated bytes, even when middleware populated req.body.
  let body:unknown
  try { body = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(raw))) }
  catch { return res.status(400).json({ok:false}) }
  const parsed = CrmInquiryWebhookSchema.safeParse(body)
  if (!parsed.success || parsed.data.eventId!==req.get('X-D4U-Event-Id')) return res.status(400).json({ok:false})
  try {
    const result = await enqueueCrmInquiry(req.scope.resolve<TrackingService>('tracking').db,parsed.data)
    return res.status(200).json(result)
  } catch (error) {
    return res.status(error instanceof TrackingInputError ? 400 : 503).json({ok:false})
  }
}
