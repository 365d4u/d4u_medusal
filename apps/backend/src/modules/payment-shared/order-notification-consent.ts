import { randomBytes } from 'node:crypto'
import type { Connection } from '../customization/store'
import {
  normalizeSmsConsentPhone,
  ORDER_NOTIFICATION_CONSENT_COPY,
  ORDER_NOTIFICATION_CONSENT_COPY_VERSION,
  ORDER_NOTIFICATION_CONSENT_DISCLOSURE,
} from '../../shared/contracts'

const FULL_CONSENT_COPY = [
  ORDER_NOTIFICATION_CONSENT_COPY,
  ORDER_NOTIFICATION_CONSENT_DISCLOSURE,
].join('\n\n')

const DEDUP_WINDOW_MINUTES = 30

function normalizeAuditPhone(raw: unknown): { phone: string | null; phoneNormalized: string | null } {
  if (typeof raw !== 'string') return { phone: null, phoneNormalized: null }
  const trimmed = raw.trim()
  if (!trimmed) return { phone: null, phoneNormalized: null }
  const standard = normalizeSmsConsentPhone(trimmed)
  if (standard) return { phone: trimmed, phoneNormalized: standard }
  const stripped = trimmed.replace(/(?:ext\.?|x)\s*\d+$/i, '').replace(/[^\d+]/g, '')
  if (/^\+?\d{7,20}$/.test(stripped)) {
    return { phone: trimmed.slice(0, 50), phoneNormalized: stripped.slice(0, 32) }
  }
  return { phone: null, phoneNormalized: null }
}

function safeSourceUrl(raw?: string | null): string {
  if (typeof raw !== 'string') return '/checkout'
  const trimmed = raw.trim()
  if (/^\/(?!\/)[^\s\u0000-\u001f\u007f]{0,499}$/.test(trimmed)) return trimmed
  return '/checkout'
}

export interface CheckoutSmsConsentAuditInput {
  first_name?: unknown
  last_name?: unknown
  email?: unknown
  phone?: unknown
  source_url?: string | null
  ip_address?: string | null
  user_agent?: string | null
}

/**
 * Non-blocking, idempotent dual-write into the existing `d4u_sms_consent_submission`
 * audit table when a customer opts in on checkout/invoice/payment-card.
 * Never throws or blocks the primary payment flow.
 */
export async function recordCheckoutSmsConsentAudit(
  db: Pick<Connection, 'query'>,
  input: CheckoutSmsConsentAuditInput
): Promise<boolean> {
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
  const { phone, phoneNormalized } = normalizeAuditPhone(input.phone)
  if (!email && !phoneNormalized) return false

  const firstName =
    (typeof input.first_name === 'string' && input.first_name.trim()) || 'Customer'
  const lastName =
    (typeof input.last_name === 'string' && input.last_name.trim()) || 'Checkout'
  const sourceUrl = safeSourceUrl(input.source_url)
  const ip =
    typeof input.ip_address === 'string' &&
    input.ip_address.trim() &&
    input.ip_address.trim() !== 'unknown'
      ? input.ip_address.trim().slice(0, 64)
      : null
  const userAgent =
    typeof input.user_agent === 'string' && input.user_agent.trim()
      ? Array.from(input.user_agent.trim()).slice(0, 512).join('')
      : null

  try {
    const existing = await db.query(
      `SELECT id FROM d4u_sms_consent_submission
       WHERE deleted_at IS NULL
         AND sms_consent = true
         AND source_url = $1
         AND lower(coalesce(email, '')) = lower($2)
         AND coalesce(phone_normalized, '') = coalesce($3, '')
         AND created_at >= now() - ($4::int * interval '1 minute')
       LIMIT 1`,
      [sourceUrl, email, phoneNormalized ?? '', DEDUP_WINDOW_MINUTES]
    )
    if (existing.rows.length > 0) return false

    const id = 'sc_' + randomBytes(12).toString('hex')
    await db.query(
      `INSERT INTO d4u_sms_consent_submission (
        id, first_name, last_name, phone, phone_normalized, email,
        sms_consent, marketing_sms_consent, terms_accepted,
        consent_copy_version, consent_copy, source_url, ip_address, user_agent
      ) VALUES ($1,$2,$3,$4,$5,$6,true,NULL,true,$7,$8,$9,$10,$11)`,
      [
        id,
        Array.from(firstName).slice(0, 100).join(''),
        Array.from(lastName).slice(0, 100).join(''),
        phone,
        phoneNormalized,
        email || null,
        ORDER_NOTIFICATION_CONSENT_COPY_VERSION,
        FULL_CONSENT_COPY,
        sourceUrl,
        ip,
        userAgent,
      ]
    )
    return true
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: 'checkout_sms_consent_audit_skipped',
        source_url: sourceUrl,
        error_name: error instanceof Error ? error.name : 'UnknownError',
      })
    )
    return false
  }
}
