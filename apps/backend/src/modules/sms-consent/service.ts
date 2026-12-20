import { MedusaService } from '@medusajs/framework/utils'
import { SmsConsentSubmission } from './models/sms-consent-submission'
import {
  SMS_CONSENT_CARRIER_DISCLOSURE, SMS_CONSENT_COPY_VERSION, SMS_CONSENT_ORDER_SUPPORT_COPY,
  SMS_CONSENT_OPTIONAL_DISCLAIMER, SMS_CONSENT_TERMS_COPY, type ValidatedSmsConsentSubmission,
} from '../../shared/contracts'

const copy = [
  SMS_CONSENT_ORDER_SUPPORT_COPY,
  SMS_CONSENT_CARRIER_DISCLOSURE,
  SMS_CONSENT_OPTIONAL_DISCLAIMER,
  SMS_CONSENT_TERMS_COPY,
].join('\n\n')

export default class SmsConsentService extends MedusaService({ SmsConsentSubmission }) {
  async record(input: ValidatedSmsConsentSubmission, ip: string, agent?: string) {
    const { id } = await this.createSmsConsentSubmissions({
      ...input,
      consent_copy_version: SMS_CONSENT_COPY_VERSION,
      consent_copy: copy,
      marketing_sms_consent: null,
      ip_address: ip === 'unknown' ? null : ip.slice(0, 64),
      user_agent: agent ? Array.from(agent).slice(0, 512).join('') : null,
    })
    return id
  }

  async search(q: string, limit: number, offset: number) {
    const text = '%' + q.replace(/[\\%_]/g, '\\$&') + '%'
    const digits = /^[\d\s()+.-]+$/.test(q) && q.replace(/\D/g, '')
    const filters = q ? { $or: [
      { email: { $ilike: text } },
      { phone: { $ilike: text } },
      ...(digits ? [{ phone_normalized: { $like: '%' + digits + '%' } }] : []),
    ] } : {}
    const [submissions, count] = await this.listAndCountSmsConsentSubmissions(filters, {
      take: limit, skip: offset, order: { created_at: 'DESC', id: 'DESC' },
    })
    return { submissions, count, limit, offset }
  }
}
