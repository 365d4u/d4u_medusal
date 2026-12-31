import { randomUUID } from 'node:crypto'
import type { Connection } from '../customization/store'
import { database } from '../payment-shared/security'
import {
  SMS_CONSENT_CARRIER_DISCLOSURE, SMS_CONSENT_COPY_VERSION, SMS_CONSENT_ORDER_SUPPORT_COPY,
  SMS_CONSENT_OPTIONAL_DISCLAIMER, SMS_CONSENT_TERMS_COPY, type ValidatedSmsConsentSubmission,
} from '../../shared/contracts'

export const SMS_CONSENT_MODULE = 'smsConsent'

export interface SmsConsentSubmissionRow {
  id: string
  first_name: string
  last_name: string
  phone: string | null
  phone_normalized: string | null
  email: string | null
  sms_consent: boolean
  marketing_sms_consent: boolean | null
  terms_accepted: boolean
  consent_copy_version: string
  consent_copy: string
  source_url: string | null
  ip_address: string | null
  user_agent: string | null
  created_at: Date
  updated_at: Date
  deleted_at: Date | null
}

type ScopeLike = {
  resolve<T = any>(key: string, options?: { allowUnregistered?: boolean }): T | undefined
}

const copy = [
  SMS_CONSENT_ORDER_SUPPORT_COPY,
  SMS_CONSENT_CARRIER_DISCLOSURE,
  SMS_CONSENT_OPTIONAL_DISCLAIMER,
  SMS_CONSENT_TERMS_COPY,
].join('\n\n')

export default class SmsConsentService {
  constructor(private readonly injectedDb?: Connection) {}

  get db(): Connection {
    return this.injectedDb ?? database(process.env.DATABASE_URL!)
  }

  async record(input: ValidatedSmsConsentSubmission, ip: string, agent?: string): Promise<string> {
    const id = `smsconsent_${randomUUID().replace(/-/g, '')}`
    const ipAddress = ip === 'unknown' ? null : ip.slice(0, 64)
    const userAgent = agent ? Array.from(agent).slice(0, 512).join('') : null
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO d4u_sms_consent_submission (
        id, first_name, last_name, phone, phone_normalized, email,
        sms_consent, marketing_sms_consent, terms_accepted,
        consent_copy_version, consent_copy, source_url,
        ip_address, user_agent, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, NULL, $8,
        $9, $10, $11,
        $12, $13, now(), now()
      ) RETURNING id`,
      [
        id,
        input.first_name,
        input.last_name,
        input.phone ?? null,
        input.phone_normalized ?? null,
        input.email ?? null,
        input.sms_consent,
        input.terms_accepted,
        SMS_CONSENT_COPY_VERSION,
        copy,
        input.source_url ?? null,
        ipAddress,
        userAgent,
      ],
    )
    return rows[0].id
  }

  async search(q: string, limit: number, offset: number) {
    const clauses = ['deleted_at IS NULL']
    const params: unknown[] = []
    if (q) {
      const text = '%' + q.replace(/[\\%_]/g, '\\$&') + '%'
      const digits = /^[\d\s()+.-]+$/.test(q) ? q.replace(/\D/g, '') : ''
      params.push(text)
      const textIdx = params.length
      const orParts = [
        `email ILIKE $${textIdx} ESCAPE '\\'`,
        `phone ILIKE $${textIdx} ESCAPE '\\'`,
      ]
      if (digits) {
        params.push('%' + digits + '%')
        orParts.push(`phone_normalized LIKE $${params.length} ESCAPE '\\'`)
      }
      clauses.push(`(${orParts.join(' OR ')})`)
    }
    const where = clauses.join(' AND ')
    const countParams = [...params]
    params.push(limit, offset)
    const [listResult, countResult] = await Promise.all([
      this.db.query<SmsConsentSubmissionRow>(
        `SELECT id, first_name, last_name, phone, phone_normalized, email,
                sms_consent, marketing_sms_consent, terms_accepted,
                consent_copy_version, consent_copy, source_url,
                ip_address, user_agent, created_at, updated_at, deleted_at
         FROM d4u_sms_consent_submission
         WHERE ${where}
         ORDER BY created_at DESC, id DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      ),
      this.db.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM d4u_sms_consent_submission WHERE ${where}`,
        countParams,
      ),
    ])
    return {
      submissions: listResult.rows,
      count: countResult.rows[0]?.count ?? 0,
      limit,
      offset,
    }
  }
}

let defaultService: SmsConsentService | undefined

export function smsConsentService(scope?: ScopeLike): SmsConsentService {
  const injected = scope?.resolve<SmsConsentService>(SMS_CONSENT_MODULE, { allowUnregistered: true })
  if (injected) return injected
  return (defaultService ??= new SmsConsentService())
}
