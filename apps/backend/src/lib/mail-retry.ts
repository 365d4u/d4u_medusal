// Public failure codes are independent of the provider's error text. A code
// describes the cause only. The transport must separately establish safe replay.
const mailCodes = [
  'smtp_connect_jitter', 'smtp_connect_timeout', 'smtp_temp_rejected',
  'smtp_rejected_550', 'smtp_auth_failed', 'smtp_not_configured', 'smtp_failed',
] as const
export type MailCode = typeof mailCodes[number]

const allowedLogCodes = new Set<string>([
  ...mailCodes, 'DELIVERY_FAILED', 'smtp_rejected', 'smtp_unconfirmed', 'template_disabled',
  'TEMPLATE_DISABLED', 'LINK_UNAVAILABLE', 'OWNER_CHANGED', 'NOTICE_MEDIA_CHANGED',
])
export function safeMailLogCode(code: unknown) {
  if (code == null) return null
  if (code === 'SMTP_UNCONFIRMED' || code === 'LEASE_EXPIRED') return 'smtp_unconfirmed'
  return typeof code === 'string' && allowedLogCodes.has(code) ? code : 'smtp_failed'
}

const network = new Set(['ESOCKET', 'ECONNECTION', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE',
  'EAI_AGAIN', 'ENOTFOUND', 'EDNS', 'SMTP_NOT_SUBMITTED'])
const timeout = new Set(['ETIMEDOUT', 'CONNECT_TIMEOUT', 'SOCKET_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT'])

export function mailCode(info: {
  code?: string
  command?: string | null
  response_code?: number | null
  timeout?: string | null
}): MailCode {
  const { code, response_code: status } = info
  if (code === 'SMTP_NOT_CONFIGURED') return 'smtp_not_configured'
  if (status === 535 || code === 'EAUTH') return 'smtp_auth_failed'
  // EENVELOPE and ESOCKET can wrap an explicit server reply.
  if (status && status >= 500 && status < 600) return 'smtp_rejected_550'
  if (status && status >= 400 && status < 500) return 'smtp_temp_rejected'
  if (timeout.has(code ?? '') || timeout.has(info.timeout ?? '')) return 'smtp_connect_timeout'
  if (code === 'EENVELOPE' || code === 'RECIPIENT_REJECTED' || code === 'SMTP_RECIPIENT_REJECTED')
    return 'smtp_rejected_550'
  if (network.has(code ?? '') || info.command === 'CONN') return 'smtp_connect_jitter'
  return 'smtp_failed'
}

const transientSeconds = [15, 60, 300, 900]
export const mailAttemptLimit = transientSeconds.length + 1

export function retrySchedule(code: MailCode): readonly number[] {
  switch (code) {
    case 'smtp_connect_timeout':
    case 'smtp_connect_jitter':
    case 'smtp_temp_rejected':
      return transientSeconds
    case 'smtp_auth_failed':
    case 'smtp_not_configured':
      return []
    default:
      return [3600]
  }
}

// Index by total attempts, even if the reason changed. null means terminal.
export function mailRetrySeconds(code: MailCode, attempt: number): number | null {
  return retrySchedule(code)[attempt - 1] ?? null
}
