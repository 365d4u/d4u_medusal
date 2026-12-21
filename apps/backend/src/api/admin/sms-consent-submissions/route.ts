import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { SMS_CONSENT_MODULE } from '../../../modules/sms-consent'
import type SmsConsentService from '../../../modules/sms-consent/service'

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { limit = '20', offset = '0', q = '' } = req.query
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || +limit < 1 || +limit > 100 ||
      typeof offset !== 'string' || !/^\d+$/.test(offset) || !Number.isSafeInteger(+offset) ||
      typeof q !== 'string' || q.length > 190 || /[\x00-\x1f]/.test(q)) {
    return res.status(400).json({ code: 'INVALID_QUERY', message: 'Invalid search or pagination.' })
  }
  try {
    const service = req.scope.resolve<SmsConsentService>(SMS_CONSENT_MODULE)
    return res.json(await service.search(q.trim(), +limit, +offset))
  } catch {
    return res.status(503).json({ code: 'SEARCH_UNAVAILABLE', message: 'Unable to retrieve submissions.' })
  }
}
