const accountSmtpKeys = [
  'ACCOUNT_SMTP_HOST', 'ACCOUNT_SMTP_PORT', 'ACCOUNT_SMTP_SECURE',
  'ACCOUNT_SMTP_USER', 'ACCOUNT_SMTP_PASSWORD', 'ACCOUNT_SMTP_FROM',
] as const

function buildSmtpSettings(
  host: string | undefined, port: string | undefined, secure: string | undefined,
  user: string | undefined, pass: string | undefined, from: string | undefined,
) {
  if (!host || !user || !pass || !from) return null
  return {
    from: { name: '365D4U', address: from },
    options: {
      host, port: Number(port || 465), secure: secure !== 'false',
      requireTLS: true, auth: { user, pass },
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
    },
  }
}

// Transport settings shared by invoice and custom-order mail.
export function paidSmtpSettings(env: NodeJS.ProcessEnv = process.env) {
  return buildSmtpSettings(
    env.PAID_SMTP_HOST, env.PAID_SMTP_PORT, env.PAID_SMTP_SECURE,
    env.PAID_SMTP_USER, env.PAID_SMTP_PASSWORD, env.PAID_SMTP_FROM,
  )
}

// Optional isolated transport settings for account OTP mail. Falls back to PAID_SMTP_*
// when no ACCOUNT_SMTP_* variable is configured, and inherits unset HOST/PORT/SECURE.
export function accountSmtpSettings(env: NodeJS.ProcessEnv = process.env) {
  if (!accountSmtpKeys.some(key => Boolean(env[key]?.trim()))) return paidSmtpSettings(env)
  return buildSmtpSettings(
    env.ACCOUNT_SMTP_HOST?.trim() || env.PAID_SMTP_HOST,
    env.ACCOUNT_SMTP_PORT?.trim() || env.PAID_SMTP_PORT,
    env.ACCOUNT_SMTP_SECURE?.trim() || env.PAID_SMTP_SECURE,
    env.ACCOUNT_SMTP_USER,
    env.ACCOUNT_SMTP_PASSWORD,
    env.ACCOUNT_SMTP_FROM,
  )
}
