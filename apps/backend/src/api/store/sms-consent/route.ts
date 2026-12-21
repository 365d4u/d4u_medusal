import type { MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { accountIp } from '../../../lib/account-rate-limit'
import { SMS_CONSENT_MODULE } from '../../../modules/sms-consent'
import type SmsConsentService from '../../../modules/sms-consent/service'
import {
  SMS_CONSENT_COPY_VERSION, SMS_CONSENT_SUCCESS_WITH_SMS, SMS_CONSENT_SUCCESS_WITHOUT_SMS,
  validateSmsConsentSubmission, type SmsConsentSubmissionResponse,
} from '../../../shared/contracts'

export async function POST(req: MedusaStoreRequest, res: MedusaResponse) {
  const result = validateSmsConsentSubmission(req.body)
  if (!result.ok) return res.status(400).json({ code: result.code, message: result.message })

  let id: string | null = null
  if (!result.honeypot) {
    try {
      const service = req.scope.resolve<SmsConsentService>(SMS_CONSENT_MODULE)
      id = await service.record(result.value, accountIp(req), req.headers['user-agent'])
    } catch {
      // ORM errors can contain the complete statement and personal information.
      return res.status(503).json({ code: 'SUBMISSION_UNAVAILABLE', message: 'Unable to save your submission. Please try again.' })
    }
  }
  const sms_consent = result.honeypot ? result.sms_consent : result.value.sms_consent
  return res.status(201).json({
    ok: true, id, sms_consent, consent_copy_version: SMS_CONSENT_COPY_VERSION,
    message: sms_consent ? SMS_CONSENT_SUCCESS_WITH_SMS : SMS_CONSENT_SUCCESS_WITHOUT_SMS,
  } satisfies SmsConsentSubmissionResponse)
}
